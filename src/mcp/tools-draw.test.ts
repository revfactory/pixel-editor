// tools-draw 수용 기준 검사. 결과 JSON만 보지 않고 같은 대상의 getPixel·celHash·colorCounts·summary로 화소와 상태를 확인한다.
// 기대 화소는 ASCII 격자로 직접 적는다(구현과 같은 계산으로 기대값을 만들지 않는다).
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트마다 지운다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BRIDGE_BUSY_MESSAGE, PXE_HOOK_VERSION } from '../debug/types';
import type { CelRef } from '../debug/types';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { toolKit } from './tool-kit';
import { drawTools } from './tools-draw';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_GROUPS, MCP_TOOL_INFO, MCP_TOOL_JSON_BUDGET } from './types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolName, TargetRouter } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const T = '#00000000';

interface Fixture {
  readonly client: Client;
  readonly router: TargetRouter;
  /** 도구가 고치는 대상(헤드리스 또는 가짜 실시간). 준비 그림과 결과 확인에 쓴다 */
  readonly target: EditorTarget;
  readonly names: readonly McpToolName[];
}

interface Called {
  readonly isError: boolean;
  /** content의 텍스트를 모두 이은 것 */
  readonly text: string;
  readonly body: Record<string, unknown>;
}

const cleanups: (() => Promise<void>)[] = [];

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});

/** 테스트마다 새 라우터·서버·클라이언트를 만든다. bridge를 주면 그 브리지의 탭을 대상으로 쓴다 */
async function setup(bridge: BridgeServer | null = null): Promise<Fixture> {
  const dir = mkdtempSync(path.join(TMP_BASE, 'tools-draw-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const files = mcpFilesApi.create(dir);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const names = drawTools.register(server, { router, files, kit: toolKit });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-draw-test', version: '1' });
  await client.connect(clientSide);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { client, router, target: router.acquire('editor_status').target, names };
}

async function call(f: Fixture, name: McpToolName, args: Record<string, unknown>): Promise<Called> {
  const r = await f.client.callTool({ name, arguments: args });
  const content: unknown = r.content;
  const parts = Array.isArray(content) ? content : [];
  const text = parts
    .map((c: unknown) => (typeof c === 'object' && c !== null && 'text' in c && typeof c.text === 'string' ? c.text : ''))
    .join('\n');
  const sc: unknown = r.structuredContent;
  const body: Record<string, unknown> = typeof sc === 'object' && sc !== null ? Object.fromEntries(Object.entries(sc)) : {};
  return { isError: r.isError === true, text, body };
}

/** 성공해야 하는 호출. 실패면 문구를 보여 주며 테스트를 멈춘다 */
async function callOk(f: Fixture, name: McpToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await call(f, name, args);
  expect(r.isError, `${name} 실패: ${r.text}`).toBe(false);
  expect(r.body.ok).toBe(true);
  return r.body;
}

/**
 * (x0, y0)부터 ASCII 격자 영역의 화소가 범례와 같은지 본다. '.'은 투명이다.
 * 실패하면 실제 격자를 같은 문자로 그려 보여 준다(범례에 없는 색은 '?')
 */
async function expectGrid(
  t: EditorTarget,
  x0: number,
  y0: number,
  rows: readonly string[],
  legend: Readonly<Record<string, string>>,
  at?: CelRef,
): Promise<void> {
  const full: Record<string, string> = { '.': T, ...legend };
  const back = new Map(Object.entries(full).map(([ch, hex]) => [hex, ch]));
  const actual: string[] = [];
  for (let j = 0; j < rows.length; j++) {
    let line = '';
    for (let i = 0; i < rows[j].length; i++) {
      const hex = await t.getPixel(x0 + i, y0 + j, at);
      line += hex === null ? '!' : (back.get(hex) ?? '?');
    }
    actual.push(line);
  }
  expect(actual).toEqual([...rows]);
}

/** 실시간 탭 하나가 연결된 것처럼 보이는 가짜 브리지. target()은 별도 엔진의 훅을 live 대상으로 감싸 돌려준다 */
function fakeBridge(live: EditorTarget): BridgeServer {
  const tab: LiveTab = {
    id: 1,
    pageUrl: 'http://localhost:5180/',
    connectedAt: '2026-10-28T00:00:00.000Z',
    hookVersion: PXE_HOOK_VERSION,
    compatible: true,
  };
  return {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => [tab],
    target: () => live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
}

const LIVE_URL = 'http://localhost:5180/';

/** 가짜 실시간 탭 대상. 헤드리스 엔진 하나를 live 대상으로 감싼다 */
function liveTarget(): EditorTarget {
  return headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
}

/** 탭을 붙였다 뗐다 할 수 있는 가짜 브리지. attached가 처음 상태다 */
function switchableBridge(live: EditorTarget, attached: boolean) {
  let current: EditorTarget | null = attached ? live : null;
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
    tabs: () => (current === null ? [] : [tab]),
    target: () => current,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return {
    bridge,
    detach: () => {
      current = null;
    },
    attach: () => {
      current = live;
    },
  };
}

/**
 * 대상이 바뀐 첫 호출의 실패 결과 모양(계약 McpToolKit.fail): isError, structuredContent.targetSwitched가 문자열,
 * 문구는 '대상이 바뀌었다: {switched}\n이번 호출은 실패했다: {원래 문구}'이고 structuredContent.error와 같다
 */
function expectSwitchedFailure(r: Called, needle: string, label: string): string {
  expect(r.isError, `${label}: ${r.text}`).toBe(true);
  expect(r.body.ok, label).toBe(false);
  const switched = r.body.targetSwitched;
  expect(typeof switched, `${label}: targetSwitched 없음 (${r.text})`).toBe('string');
  expect(String(switched).length, label).toBeGreaterThan(0);
  expect(r.text.startsWith(`대상이 바뀌었다: ${String(switched)}\n이번 호출은 실패했다: `), `${label}: ${r.text}`).toBe(true);
  expect(r.text, label).toContain(needle);
  expect(r.body.error, label).toBe(r.text);
  return String(switched);
}

describe('drawTools 등록', () => {
  it("listTools()의 도구 이름 집합이 MCP_TOOL_GROUPS['draw']와 같고(7개), register가 돌려준 배열도 같다", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const listed = tools.map((t) => t.name).sort();
    expect(listed).toHaveLength(7);
    expect(listed).toEqual([...MCP_TOOL_GROUPS.draw].sort());
    expect([...f.names]).toEqual([...MCP_TOOL_GROUPS.draw]);
    expect(drawTools.id).toBe('draw');
  });

  it("모든 도구의 inputSchema.type이 'object'이고 최상위에 anyOf·oneOf가 없으며 모든 properties에 description이 있다. 도구 description은 100자 이상이다. title이 MCP_TOOL_INFO의 title이고, annotations가 readOnly 도구는 readOnlyHint true, 나머지는 destructiveHint가 MCP_TOOL_INFO의 destructive 값이다", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    expect(tools).toHaveLength(7);
    for (const tool of tools) {
      const name = MCP_TOOL_GROUPS.draw.find((n) => n === tool.name);
      expect(name, tool.name).toBeDefined();
      if (name === undefined) continue;
      const schema: Record<string, unknown> = Object.fromEntries(Object.entries(tool.inputSchema));
      expect(schema.type, name).toBe('object');
      expect(schema, name).not.toHaveProperty('anyOf');
      expect(schema, name).not.toHaveProperty('oneOf');
      const props = tool.inputSchema.properties ?? {};
      expect(Object.keys(props).length, name).toBeGreaterThan(0);
      for (const [key, prop] of Object.entries(props)) {
        const desc: unknown = Object(prop).description;
        expect(typeof desc, `${name}.${key}`).toBe('string');
        expect(String(desc).length, `${name}.${key}`).toBeGreaterThan(0);
      }
      expect((tool.description ?? '').length, name).toBeGreaterThanOrEqual(100);
      const info = MCP_TOOL_INFO[name];
      expect(tool.title, name).toBe(info.title);
      if (info.readOnly) expect(tool.annotations, name).toEqual({ readOnlyHint: true });
      else expect(tool.annotations, name).toEqual({ destructiveHint: info.destructive });
    }
  });

  it("JSON.stringify((await client.listTools()).tools, null, 2).length가 MCP_TOOL_JSON_BUDGET['draw'] 이하다", async () => {
    const f = await setup();
    const size = JSON.stringify((await f.client.listTools()).tools, null, 2).length;
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.draw);
  });

  it("effect_replace_color 설명에 'export_sheet'와 '직접'이 있다(listTools 결과)", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const desc = tools.find((t) => t.name === 'effect_replace_color')?.description ?? '';
    expect(desc).toContain('export_sheet');
    expect(desc).toContain('직접');
    // 원본 색 결과를 남기는 방법이 교체보다 먼저라는 뜻과 다른 저장 수단도 함께 있다
    expect(desc).toContain('먼저');
    expect(desc).toContain('project_save');
  });

  it('src/mcp/tools-draw.ts에 다른 tools-*.ts import와 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const src = readFileSync(path.join(PROJECT_ROOT, 'src', 'mcp', 'tools-draw.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]\.\/tools-/);
    expect(src).not.toMatch(/import\(\s*['"]\.\/tools-/);
    expect(src).not.toMatch(/console\.(log|info|debug)\b/);
  });
});

describe('draw_pixel_map', () => {
  it("draw_pixel_map {rows: ['K.K', '.K.', 'K.K'], legend: {K: '#080808', '.': null}, x: 2, y: 3}은 ok, pixelsChanged 5, changed true이고 대상의 getPixel(2, 3)이 '#080808'이다. 대상 run({type: 'edit.undo'}) 한 번 뒤 celHash가 호출 전과 같다", async () => {
    const f = await setup();
    const hash0 = await f.target.celHash();
    const body = await callOk(f, 'draw_pixel_map', { rows: ['K.K', '.K.', 'K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 });
    expect(body.pixelsChanged).toBe(5);
    expect(body.changed).toBe(true);
    expect(body.target).toBe('headless');
    expect(body.undoDepth).toBe(1);
    expect(await f.target.getPixel(2, 3)).toBe('#080808');
    // x 1~5, y 2~6 창
    await expectGrid(f.target, 1, 2, ['.....', '.K.K.', '..K..', '.K.K.', '.....'], { K: '#080808' });
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);
  });

  it('범례 값이 null인 문자 칸은 이미 칠한 화소를 건드리지 않고, 같은 격자를 다시 칠하면 pixelsChanged 0·changed false로 실행 취소 기록이 늘지 않는다', async () => {
    const f = await setup();
    await f.target.drawPixelMap({ rows: ['W'], legend: { W: '#f8f8f8' }, x: 3, y: 3 });
    const body = await callOk(f, 'draw_pixel_map', { rows: ['K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 });
    expect(body.pixelsChanged).toBe(2);
    await expectGrid(f.target, 2, 3, ['KWK'], { K: '#080808', W: '#f8f8f8' });
    const again = await callOk(f, 'draw_pixel_map', { rows: ['K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 });
    expect(again.pixelsChanged).toBe(0);
    expect(again.changed).toBe(false);
    expect(again.undoDepth).toBe(2);
  });

  it("draw_pixel_map은 다음에서 isError이고 celHash가 그대로이며 문구에 괄호 안 문자열이 있다: x 31의 3열 격자('0~29'), legend {K: 'red'}('#rrggbb'), legend {K: '#fff'}('#rrggbb'), 레이어 1개 문서에서 layer 3(\"0 '\"), 프레임 1개 문서에서 frame 2('0~0'), rows ['KZ']와 legend {K: '#080808'}('Z')", async () => {
    const f = await setup();
    const hash0 = await f.target.celHash();
    const rev0 = (await f.target.summary()).revision;
    const cases: readonly [Record<string, unknown>, string][] = [
      [{ rows: ['K.K'], legend: { K: '#080808', '.': null }, x: 31 }, '0~29'],
      [{ rows: ['K'], legend: { K: 'red' } }, '#rrggbb'],
      [{ rows: ['K'], legend: { K: '#fff' } }, '#rrggbb'],
      [{ rows: ['K'], legend: { K: '#080808' }, layer: 3 }, "0 '"],
      [{ rows: ['K'], legend: { K: '#080808' }, frame: 2 }, '0~0'],
      [{ rows: ['KZ'], legend: { K: '#080808' } }, 'Z'],
    ];
    for (const [args, needle] of cases) {
      const r = await call(f, 'draw_pixel_map', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.text, JSON.stringify(args)).toContain(needle);
      expect(await f.target.celHash()).toBe(hash0);
    }
    expect((await f.target.summary()).revision).toBe(rev0);
  });

  it('1×1 문서에서 draw_pixel_map {rows: [K]}는 그 화소 하나를 칠하고, 2열 격자는 x 0~… 범위가 없어 isError다', async () => {
    const f = await setup();
    expect((await f.target.run({ type: 'document.new', options: { width: 1, height: 1 } })).ok).toBe(true);
    const body = await callOk(f, 'draw_pixel_map', { rows: ['K'], legend: { K: '#c808f8' } });
    expect(body.pixelsChanged).toBe(1);
    expect(await f.target.getPixel(0, 0)).toBe('#c808f8');
    const big = await call(f, 'draw_pixel_map', { rows: ['KK'], legend: { K: '#080808' } });
    expect(big.isError).toBe(true);
    expect(await f.target.getPixel(0, 0)).toBe('#c808f8');
  });
});

describe('draw_stroke', () => {
  it("draw_stroke {tool: 'pen', points: [{x: 1, y: 1}, {x: 4, y: 1}], color: '#c808f8'}는 ok이고 (1,1)~(4,1) 네 화소가 '#c808f8', summary.primary가 '#c808f8'이다. 실행 취소 한 번이면 celHash가 호출 전과 같다", async () => {
    const f = await setup();
    const hash0 = await f.target.celHash();
    const body = await callOk(f, 'draw_stroke', { tool: 'pen', points: [{ x: 1, y: 1 }, { x: 4, y: 1 }], color: '#c808f8' });
    expect(body.primary).toBe('#c808f8');
    expect(body.tool).toBe('pen');
    expect(body.changed).toBe(true);
    await expectGrid(f.target, 0, 0, ['......', '.PPPP.', '......'], { P: '#c808f8' });
    expect((await f.target.summary()).primary).toBe('#c808f8');
    expect((await f.target.summary()).undoDepth).toBe(1);
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);
  });

  it("빈 32×32에서 draw_stroke {tool: 'fill', points: [{x: 10, y: 10}], color: '#08f8f8'}는 colorCounts를 {'#08f8f8': 1024}로 만들고 실행 취소 한 번이면 celHash가 되돌아간다. draw_stroke {tool: 'rect', points: [{x: 0, y: 0}, {x: 3, y: 2}]}(도형 채움 끔)은 테두리 10화소를 칠한다", async () => {
    const f = await setup();
    const s0 = await f.target.summary();
    expect([s0.width, s0.height]).toEqual([32, 32]);
    const hash0 = await f.target.celHash();
    await callOk(f, 'draw_stroke', { tool: 'fill', points: [{ x: 10, y: 10 }], color: '#08f8f8' });
    expect(await f.target.colorCounts()).toEqual({ '#08f8f8': 1024 });
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);

    expect((await f.target.summary()).toolOptions.shapeFilled).toBe(false);
    await callOk(f, 'draw_stroke', { tool: 'rect', points: [{ x: 0, y: 0 }, { x: 3, y: 2 }] });
    expect(await f.target.colorCounts()).toEqual({ '#08f8f8': 10 });
    await expectGrid(f.target, 0, 0, ['RRRR.', 'R..R.', 'RRRR.', '.....'], { R: '#08f8f8' });
  });

  it("draw_stroke의 points [{x: 0, y: 0}, {x: 32, y: 0}]은 isError이고 문구에 'points[1]'과 '0~31'이 있으며 celHash가 그대로다. 레이어 두 개 문서에서 {layer: 1}을 주면 summary.activeLayerIndex가 1이고 레이어 1 셀에 칠해진다. {tool: 'eyedropper', points: [{x: 1, y: 1}]}은 summary.primary를 (1,1)의 색으로 바꾼다", async () => {
    const f = await setup();
    const hash0 = await f.target.celHash();
    const bad = await call(f, 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }, { x: 32, y: 0 }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('points[1]');
    expect(bad.text).toContain('0~31');
    expect(await f.target.celHash()).toBe(hash0);

    // 레이어 두 개, 활성은 0번(아래)
    expect((await f.target.run({ type: 'layer.add' })).ok).toBe(true);
    const two = await f.target.summary();
    expect(two.layers).toHaveLength(2);
    expect((await f.target.run({ type: 'layer.select', layerId: two.layers[0].id })).ok).toBe(true);
    expect((await f.target.summary()).activeLayerIndex).toBe(0);
    const layer0 = await f.target.celHash({ layer: 0 });
    const body = await callOk(f, 'draw_stroke', { tool: 'pen', points: [{ x: 2, y: 2 }], color: '#f8c808', layer: 1 });
    expect(body.activeLayerIndex).toBe(1);
    expect((await f.target.summary()).activeLayerIndex).toBe(1);
    expect(await f.target.getPixel(2, 2, { layer: 1 })).toBe('#f8c808');
    expect(await f.target.celHash({ layer: 0 })).toBe(layer0);
    expect(await f.target.colorCounts({ layer: 1 })).toEqual({ '#f8c808': 1 });

    // 스포이트: (1,1)에 다른 색을 칠해 두고 주 색이 그 색이 되는지 본다
    await f.target.drawPixelMap({ rows: ['G'], legend: { G: '#30a050' }, x: 1, y: 1 }, { layer: 1 });
    expect((await f.target.summary()).primary).toBe('#f8c808');
    const picked = await callOk(f, 'draw_stroke', { tool: 'eyedropper', points: [{ x: 1, y: 1 }] });
    expect(picked.primary).toBe('#30a050');
    expect((await f.target.summary()).primary).toBe('#30a050');
  });

  it('draw_stroke {frame: 1}은 프레임 1을 활성으로 바꾸고 그 셀에만 칠한다. 1×1 문서에서 점 (1, 0)은 문구에 0~0이 있는 isError다', async () => {
    const f = await setup();
    expect((await f.target.run({ type: 'frame.add' })).ok).toBe(true);
    expect((await f.target.run({ type: 'frame.select', index: 0 })).ok).toBe(true);
    const body = await callOk(f, 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }], color: '#080808', frame: 1 });
    expect(body.activeFrame).toBe(1);
    expect(await f.target.getPixel(0, 0, { frame: 1 })).toBe('#080808');
    expect(await f.target.getPixel(0, 0, { frame: 0 })).toBe(T);

    expect((await f.target.run({ type: 'document.new', options: { width: 1, height: 1 } })).ok).toBe(true);
    const out = await call(f, 'draw_stroke', { tool: 'pen', points: [{ x: 1, y: 0 }] });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('points[0]');
    expect(out.text).toContain('0~0');
  });

  it('tool_set {symmetry: true} 뒤 draw_stroke 펜 (1,1)은 대칭 위치 (30,1)에도 칠한다(실제 도구 경로)', async () => {
    const f = await setup();
    await callOk(f, 'tool_set', { symmetry: true });
    await callOk(f, 'draw_stroke', { tool: 'pen', points: [{ x: 1, y: 1 }], color: '#080808' });
    expect(await f.target.colorCounts()).toEqual({ '#080808': 2 });
    expect(await f.target.getPixel(1, 1)).toBe('#080808');
    expect(await f.target.getPixel(30, 1)).toBe('#080808');
  });
});

describe('selection_edit', () => {
  it("selection_edit {op: 'set', x: 0, y: 0, width: 4, height: 4} 뒤 summary.selection이 {x: 0, y: 0, w: 4, h: 4}이고, {op: 'delete'}가 그 안의 화소를 지우며 실행 취소 한 번이면 celHash가 되돌아간다. 선택 없이 {op: 'delete'}는 isError다. {op: 'set'}(width 없음)은 isError이고 문구에 'width'가 있다", async () => {
    const f = await setup();
    const none = await call(f, 'selection_edit', { op: 'delete' });
    expect(none.isError).toBe(true);

    await f.target.drawPixelMap({ rows: ['WWWWWW', 'WWWWWW', 'WWWWWW', 'WWWWWW', 'WWWWWW', 'WWWWWW'], legend: { W: '#f8f8f8' } });
    const set = await callOk(f, 'selection_edit', { op: 'set', x: 0, y: 0, width: 4, height: 4 });
    expect(set.selection).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    expect((await f.target.summary()).selection).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    expect(set.changed).toBe(false);

    const hash0 = await f.target.celHash();
    const del = await callOk(f, 'selection_edit', { op: 'delete' });
    expect(del.changed).toBe(true);
    await expectGrid(f.target, 0, 0, ['....WW', '....WW', '....WW', '....WW', 'WWWWWW', 'WWWWWW'], { W: '#f8f8f8' });
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);

    const noWidth = await call(f, 'selection_edit', { op: 'set' });
    expect(noWidth.isError).toBe(true);
    expect(noWidth.text).toContain('width');
  });

  it("(0,0)~(1,0)을 칠하고 selection_edit {op: 'set', x: 0, y: 0, width: 2, height: 1} 뒤 {op: 'move', dx: 2, dy: 0}이면 (2,0)·(3,0)이 그 색이고 (0,0)이 투명이다. 실행 취소 한 번이면 celHash가 되돌아간다. {op: 'move', dx: 40, dy: 0}은 isError이고 문구에 '31'이 있다", async () => {
    const f = await setup();
    await f.target.drawPixelMap({ rows: ['PP'], legend: { P: '#c808f8' } });
    await callOk(f, 'selection_edit', { op: 'set', x: 0, y: 0, width: 2, height: 1 });
    const hash0 = await f.target.celHash();
    const moved = await callOk(f, 'selection_edit', { op: 'move', dx: 2, dy: 0 });
    expect(moved.changed).toBe(true);
    expect(moved.selection).toEqual({ x: 2, y: 0, w: 2, h: 1 });
    await expectGrid(f.target, 0, 0, ['..PP..', '......'], { P: '#c808f8' });
    expect((await f.target.summary()).undoDepth).toBe(2);
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);

    const hash1 = await f.target.celHash();
    const far = await call(f, 'selection_edit', { op: 'move', dx: 40, dy: 0 });
    expect(far.isError).toBe(true);
    expect(far.text).toContain('31');
    expect(await f.target.celHash()).toBe(hash1);
  });

  it("선택 영역이 없으면 {op: 'move', dx: -1, dy: 1}이 셀 전체를 옮긴다. op가 쓰지 않는 필드·빠진 dy·0 이동·문서와 겹치지 않는 set은 isError다", async () => {
    const f = await setup();
    await f.target.drawPixelMap({ rows: ['.A', 'B.'], legend: { A: '#080808', B: '#f8f8f8', '.': null }, x: 1, y: 0 });
    await callOk(f, 'selection_edit', { op: 'move', dx: -1, dy: 1 });
    await expectGrid(f.target, 0, 0, ['...', '.A.', 'B..'], { A: '#080808', B: '#f8f8f8' });
    expect((await f.target.summary()).selection).toBeNull();

    const hash0 = await f.target.celHash();
    const extra = await call(f, 'selection_edit', { op: 'all', x: 0 });
    expect(extra.isError).toBe(true);
    expect(extra.text).toContain('x');
    const noDy = await call(f, 'selection_edit', { op: 'move', dx: 1 });
    expect(noDy.isError).toBe(true);
    expect(noDy.text).toContain('dy');
    const zero = await call(f, 'selection_edit', { op: 'move', dx: 0, dy: 0 });
    expect(zero.isError).toBe(true);
    const outside = await call(f, 'selection_edit', { op: 'set', x: 40, y: 0, width: 2, height: 2 });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('0~31');
    expect(await f.target.celHash()).toBe(hash0);
    expect((await f.target.summary()).selection).toBeNull();

    const all = await callOk(f, 'selection_edit', { op: 'all' });
    expect(all.selection).toEqual({ x: 0, y: 0, w: 32, h: 32 });
    const clear = await callOk(f, 'selection_edit', { op: 'clear' });
    expect(clear.selection).toBeNull();
  });
});

describe('effect_outline·effect_replace_color', () => {
  it("(5,5)~(6,6) 2×2를 '#f8f8f8'로 칠한 뒤 effect_outline {color: '#080808'}은 ok이고 '#080808' 화소가 8개, summary.effects.outline.color가 '#080808', notice에 '8'이 있다. 실행 취소 한 번이면 celHash가 되돌아간다. 이어서 effect_outline {color: '#08f8f8'}을 부르면 '#08f8f8' 화소가 생기고 '#080808' 8개는 그대로다", async () => {
    const f = await setup();
    await f.target.drawPixelMap({ rows: ['WW', 'WW'], legend: { W: '#f8f8f8' }, x: 5, y: 5 });
    const hash0 = await f.target.celHash();
    const body = await callOk(f, 'effect_outline', { color: '#080808' });
    expect(body.changed).toBe(true);
    expect(await f.target.colorCounts()).toEqual({ '#f8f8f8': 4, '#080808': 8 });
    expect((await f.target.summary()).effects.outline.color).toBe('#080808');
    expect(body.effects).toMatchObject({ outline: { color: '#080808' } });
    expect(String(body.notice)).toContain('8');
    expect((await f.target.summary()).undoDepth).toBe(2);
    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await f.target.celHash()).toBe(hash0);

    // 다시 검은 외곽선을 칠한 뒤 이어서 시안 외곽선
    await callOk(f, 'effect_outline', { color: '#080808' });
    const second = await callOk(f, 'effect_outline', { color: '#08f8f8' });
    expect(second.effects).toMatchObject({ outline: { placement: 'outside', neighbors: 4, color: '#08f8f8' } });
    expect(await f.target.colorCounts()).toEqual({ '#f8f8f8': 4, '#080808': 8, '#08f8f8': 12 });
    // x 2~9, y 2~9 창
    await expectGrid(
      f.target,
      2,
      2,
      ['........', '...CC...', '..CKKC..', '.CKWWKC.', '.CKWWKC.', '..CKKC..', '...CC...', '........'],
      { W: '#f8f8f8', K: '#080808', C: '#08f8f8' },
    );
  });

  it('effect_outline {neighbors: 8, placement: inside}처럼 준 값은 효과 설정에 남고, 생략한 색은 지금 설정 색을 쓴다', async () => {
    const f = await setup();
    await f.target.drawPixelMap({ rows: ['WWW', 'WWW', 'WWW'], legend: { W: '#f8f8f8' }, x: 1, y: 1 });
    const body = await callOk(f, 'effect_outline', { placement: 'inside', neighbors: 8 });
    expect(body.effects).toEqual({
      outline: { placement: 'inside', neighbors: 8, color: '#080808' },
      replace: { from: '#08f8f8', to: '#c808f8' },
      scope: 'cel',
    });
    await expectGrid(f.target, 0, 0, ['.....', '.KKK.', '.KWK.', '.KKK.', '.....'], { W: '#f8f8f8', K: '#080808' });
  });

  it("effect_replace_color {from: '#080808', to: '#c808f8', scope: 'all'}은 '#080808' 화소를 모두 '#c808f8'로 바꾸고 summary.effects.scope가 'all'이다. 실행 취소 한 번이면 celHash가 되돌아간다. from과 to가 같으면 isError다", async () => {
    const f = await setup();
    expect((await f.target.run({ type: 'frame.add' })).ok).toBe(true);
    await f.target.drawPixelMap({ rows: ['KK.', '.KW'], legend: { K: '#080808', W: '#f8f8f8', '.': null } }, { frame: 0 });
    await f.target.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 5, y: 5 }, { frame: 1 });
    const hash0 = [await f.target.celHash({ frame: 0 }), await f.target.celHash({ frame: 1 })];
    const effects0 = (await f.target.summary()).effects;

    const same = await call(f, 'effect_replace_color', { from: '#080808', to: '#080808' });
    expect(same.isError).toBe(true);
    expect((await f.target.summary()).effects).toEqual(effects0);

    const body = await callOk(f, 'effect_replace_color', { from: '#080808', to: '#c808f8', scope: 'all' });
    expect(body.changed).toBe(true);
    expect(await f.target.colorCounts('all')).toEqual({ '#c808f8': 4, '#f8f8f8': 1 });
    await expectGrid(f.target, 0, 0, ['PP.', '.PW'], { P: '#c808f8', W: '#f8f8f8' }, { frame: 0 });
    expect(await f.target.getPixel(5, 5, { frame: 1 })).toBe('#c808f8');
    expect((await f.target.summary()).effects.scope).toBe('all');
    expect(body.effects).toMatchObject({ replace: { from: '#080808', to: '#c808f8' }, scope: 'all' });
    expect(String(body.notice)).toContain('4');

    expect((await f.target.run({ type: 'edit.undo' })).ok).toBe(true);
    expect([await f.target.celHash({ frame: 0 }), await f.target.celHash({ frame: 1 })]).toEqual(hash0);
  });
});

describe('color_set·tool_set', () => {
  it("color_set {primary: '#08f8f8', secondary: '#c808f8'} 뒤 summary.primary·secondary가 그 값이고, {swap: true} 뒤 서로 바뀐다. {}는 isError다", async () => {
    const f = await setup();
    const set = await callOk(f, 'color_set', { primary: '#08f8f8', secondary: '#c808f8' });
    expect(set).toMatchObject({ primary: '#08f8f8', secondary: '#c808f8', changed: false });
    const s1 = await f.target.summary();
    expect([s1.primary, s1.secondary]).toEqual(['#08f8f8', '#c808f8']);
    const swapped = await callOk(f, 'color_set', { swap: true });
    expect(swapped).toMatchObject({ primary: '#c808f8', secondary: '#08f8f8' });
    const s2 = await f.target.summary();
    expect([s2.primary, s2.secondary]).toEqual(['#c808f8', '#08f8f8']);
    const empty = await call(f, 'color_set', {});
    expect(empty.isError).toBe(true);
    expect((await f.target.summary()).undoDepth).toBe(0);
  });

  it("tool_set {tool: 'rect', brushSize: 3, shapeFilled: true} 뒤 summary.tool이 'rect', toolOptions.brushSize 3, shapeFilled true다. tool_set {brushSize: 1} 뒤 draw_stroke {tool: 'rect', points: [{x: 0, y: 0}, {x: 3, y: 2}]}가 채운 사각형 12화소를 칠한다. 32×32에서 {symmetryAxis2: 100}은 isError이고 문구에 '0~62'가 있다. {}는 isError다", async () => {
    const f = await setup();
    const body = await callOk(f, 'tool_set', { tool: 'rect', brushSize: 3, shapeFilled: true });
    expect(body.tool).toBe('rect');
    expect(body.toolOptions).toMatchObject({ brushSize: 3, shapeFilled: true });
    const s1 = await f.target.summary();
    expect(s1.tool).toBe('rect');
    expect(s1.toolOptions.brushSize).toBe(3);
    expect(s1.toolOptions.shapeFilled).toBe(true);

    await callOk(f, 'tool_set', { brushSize: 1 });
    await callOk(f, 'draw_stroke', { tool: 'rect', points: [{ x: 0, y: 0 }, { x: 3, y: 2 }], color: '#080808' });
    expect(await f.target.colorCounts()).toEqual({ '#080808': 12 });
    await expectGrid(f.target, 0, 0, ['KKKK.', 'KKKK.', 'KKKK.', '.....'], { K: '#080808' });

    const axis = await call(f, 'tool_set', { symmetryAxis2: 100 });
    expect(axis.isError).toBe(true);
    expect(axis.text).toContain('0~62');
    expect((await f.target.summary()).toolOptions.symmetryAxis2).toBeNull();
    const empty = await call(f, 'tool_set', {});
    expect(empty.isError).toBe(true);
  });

  it('tool_set {symmetryAxis2: 62}와 {symmetryAxis2: null}은 그 값으로 바꾸고, 같은 값을 다시 주면 결과에 message가 있다', async () => {
    const f = await setup();
    const b62 = await callOk(f, 'tool_set', { symmetryAxis2: 62 });
    expect(b62.toolOptions).toMatchObject({ symmetryAxis2: 62 });
    const again = await callOk(f, 'tool_set', { symmetryAxis2: 62 });
    expect(typeof again.message).toBe('string');
    const reset = await callOk(f, 'tool_set', { symmetryAxis2: null });
    expect(reset.toolOptions).toMatchObject({ symmetryAxis2: null });
    expect((await f.target.summary()).toolOptions.symmetryAxis2).toBeNull();
  });
});

describe('실시간 대상', () => {
  it('브라우저 탭이 연결되어 있으면 draw_pixel_map·draw_stroke가 그 탭(live)의 문서를 고치고 결과 target이 live다', async () => {
    const live = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
    const f = await setup(fakeBridge(live));
    expect(f.target.kind).toBe('live');
    const body = await callOk(f, 'draw_pixel_map', { rows: ['KK'], legend: { K: '#080808' }, x: 4, y: 4 });
    expect(body.target).toBe('live');
    expect(await live.getPixel(4, 4)).toBe('#080808');
    expect(await live.getPixel(5, 4)).toBe('#080808');
    const stroke = await callOk(f, 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }], color: '#08f8f8' });
    expect(stroke.target).toBe('live');
    expect(await live.colorCounts()).toEqual({ '#080808': 2, '#08f8f8': 1 });
    expect(f.router.status().current).toBe('live');
  });
});

describe('대상 변경 알림(B42)', () => {
  /** 실시간 탭에 붙은 채 시작해(setup의 acquire가 live를 기억) 탭을 뗀 상태. 다음 도구 호출이 헤드리스로 바뀐 첫 호출이다 */
  async function liveThenHeadless(): Promise<{ f: Fixture; live: EditorTarget }> {
    const live = liveTarget();
    const sw = switchableBridge(live, true);
    const f = await setup(sw.bridge);
    expect(f.target.kind).toBe('live');
    sw.detach();
    return { f, live };
  }

  it("가짜 브리지로 실시간 → 헤드리스로 바뀐 첫 호출이 draw_stroke {tool: 'pen', points: [{x: 500, y: 0}]}, draw_pixel_map {rows: ['Z'], legend: {K: '#080808'}}, selection_edit {op: 'move', dx: 0, dy: 0}, color_set {}이면 각각 isError이고 structuredContent.targetSwitched가 문자열이다", async () => {
    const cases: readonly [McpToolName, Record<string, unknown>, string][] = [
      ['draw_stroke', { tool: 'pen', points: [{ x: 500, y: 0 }] }, 'points[0]'],
      ['draw_pixel_map', { rows: ['Z'], legend: { K: '#080808' } }, "'Z'"],
      ['selection_edit', { op: 'move', dx: 0, dy: 0 }, '모두 0'],
      ['color_set', {}, '바꿀 값이 없다'],
    ];
    for (const [tool, args, needle] of cases) {
      const { f, live } = await liveThenHeadless();
      const r = await call(f, tool, args);
      const switched = expectSwitchedFailure(r, needle, tool);
      // 헤드리스로 돌아온 사실(탭 연결이 없어졌다)을 알리는 문구다
      expect(switched, tool).toContain('헤드리스');
      // 바뀐 사실은 한 번만 온다: 다음 호출은 헤드리스에서 성공하고 targetSwitched가 없다
      const next = await callOk(f, 'color_set', { primary: '#080808' });
      expect(next.target, tool).toBe('headless');
      expect(next, tool).not.toHaveProperty('targetSwitched');
      // 실패한 호출은 어느 문서도 바꾸지 않았다
      expect(await live.colorCounts('all'), tool).toEqual({});
      const headless = f.router.acquire('editor_status').target;
      expect(headless.kind, tool).toBe('headless');
      expect(await headless.colorCounts('all'), tool).toEqual({});
      expect((await headless.summary()).undoDepth, tool).toBe(0);
    }
  });

  it('acquire 뒤 입력 검사의 다른 실패(레이어·프레임·격자 범위, selection_edit 필드·범위·선택 없음, 같은 색 교체, tool_set 값 없음·축 범위)도 대상이 바뀐 첫 호출이면 targetSwitched를 싣는다', async () => {
    const cases: readonly [McpToolName, Record<string, unknown>, string][] = [
      ['draw_pixel_map', { rows: ['K'], legend: { K: '#080808' }, layer: 3 }, "0 '"],
      ['draw_pixel_map', { rows: ['K'], legend: { K: '#080808' }, frame: 2 }, '0~0'],
      ['draw_pixel_map', { rows: ['KKK'], legend: { K: '#080808' }, x: 31 }, '0~29'],
      ['draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }], layer: 3 }, "0 '"],
      ['draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }], frame: 2 }, '0~0'],
      ['selection_edit', { op: 'all', x: 0 }, '받지 않는다'],
      ['selection_edit', { op: 'set' }, 'width'],
      ['selection_edit', { op: 'set', x: 40, y: 0, width: 2, height: 2 }, '0~31'],
      ['selection_edit', { op: 'delete' }, '선택 영역이 없어'],
      ['selection_edit', { op: 'move', dx: 1 }, 'dy'],
      ['selection_edit', { op: 'move', dx: 40, dy: 0 }, '-31~31'],
      ['effect_replace_color', { from: '#080808', to: '#080808ff' }, '같은 색'],
      ['tool_set', {}, '바꿀 값이 없다'],
      ['tool_set', { symmetryAxis2: 100 }, '0~62'],
    ];
    for (const [tool, args, needle] of cases) {
      const { f } = await liveThenHeadless();
      const label = `${tool} ${JSON.stringify(args)}`;
      expectSwitchedFailure(await call(f, tool, args), needle, label);
      const headless = f.router.acquire('editor_status').target;
      expect(headless.kind, label).toBe('headless');
      expect((await headless.summary()).undoDepth, label).toBe(0);
    }
  });

  it('헤드리스 → 실시간으로 바뀐 첫 호출에서 탭이 던진 Error(응답 없음, 그리는 중)·액션 ok=false(expectOk 포함)도 실패 결과에 targetSwitched와 원래 문구를 함께 싣는다', async () => {
    const NO_REPLY = '브라우저 탭이 10초 안에 응답하지 않았다(가짜)';
    const failRun = (type: string, message: string) => (base: EditorTarget): Partial<EditorTarget> => ({
      run: async (action) => (action.type === type ? { ok: false, message } : base.run(action)),
    });
    const cases: readonly [string, (base: EditorTarget) => Partial<EditorTarget>, McpToolName, Record<string, unknown>, string][] = [
      [
        '요약 응답 없음',
        () => ({
          summary: async () => {
            throw new Error(NO_REPLY);
          },
        }),
        'draw_pixel_map',
        { rows: ['K'], legend: { K: '#080808' } },
        NO_REPLY,
      ],
      [
        '격자 그리기 중 그리는 중',
        () => ({
          drawPixelMap: async () => {
            throw new Error(BRIDGE_BUSY_MESSAGE);
          },
        }),
        'draw_pixel_map',
        { rows: ['K'], legend: { K: '#080808' } },
        BRIDGE_BUSY_MESSAGE,
      ],
      [
        '획 중 그리는 중',
        () => ({
          stroke: async () => {
            throw new Error(BRIDGE_BUSY_MESSAGE);
          },
        }),
        'draw_stroke',
        { tool: 'pen', points: [{ x: 0, y: 0 }] },
        BRIDGE_BUSY_MESSAGE,
      ],
      ['획 결과 ok=false', (base) => ({ stroke: async (tool, points) => (tool === 'pen' ? { ok: false, message: '가짜 획 실패' } : base.stroke(tool, points)) }), 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }] }, '가짜 획 실패'],
      ['주 색 지정 실패(expectOk)', failRun('color.setPrimary', '가짜 주 색 실패'), 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }], color: '#c808f8' }, '주 색 지정: 가짜 주 색 실패'],
      ['선택 전체 실패', failRun('selection.selectAll', '가짜 선택 실패'), 'selection_edit', { op: 'all' }, '가짜 선택 실패'],
      ['효과 설정 실패(expectOk)', failRun('effects.set', '가짜 설정 실패'), 'effect_outline', { color: '#080808' }, '효과 설정: 가짜 설정 실패'],
      ['외곽선 적용 실패', failRun('outline.apply', '가짜 외곽선 실패'), 'effect_outline', {}, '가짜 외곽선 실패'],
      ['색 교체 적용 실패', failRun('colorReplace.apply', '가짜 교체 실패'), 'effect_replace_color', { from: '#080808', to: '#c808f8' }, '가짜 교체 실패'],
      ['색 맞바꾸기 실패(expectOk)', failRun('color.swap', '가짜 맞바꾸기 실패'), 'color_set', { swap: true }, '색 맞바꾸기: 가짜 맞바꾸기 실패'],
      ['도구 선택 실패(expectOk)', failRun('tool.select', '가짜 도구 실패'), 'tool_set', { tool: 'pen' }, '도구 선택: 가짜 도구 실패'],
    ];
    for (const [label, override, tool, args, needle] of cases) {
      const base = liveTarget();
      const wrapped: EditorTarget = { ...base, ...override(base) };
      const sw = switchableBridge(wrapped, false);
      const f = await setup(sw.bridge);
      expect(f.target.kind, label).toBe('headless');
      sw.attach();
      const switched = expectSwitchedFailure(await call(f, tool, args), needle, label);
      // 탭이 연결되어 그 탭을 고치게 됐다는 문구다
      expect(switched, label).toContain('브라우저 탭');
      expect(switched, label).toContain(LIVE_URL);
      // 실패한 호출은 탭 문서를 바꾸지 않았다
      expect(await base.colorCounts('all'), label).toEqual({});
      expect((await base.summary()).undoDepth, label).toBe(0);
    }
  });

  it('실시간 탭에서 사람이 그리는 중이라 브리지가 BRIDGE_BUSY_MESSAGE로 거부하면 draw_pixel_map·draw_stroke의 실패 문구가 그 문구 그대로다(대상이 바뀌지 않은 호출에는 targetSwitched가 없다)', async () => {
    const base = liveTarget();
    const busy: EditorTarget = {
      ...base,
      drawPixelMap: async () => {
        throw new Error(BRIDGE_BUSY_MESSAGE);
      },
      stroke: async () => {
        throw new Error(BRIDGE_BUSY_MESSAGE);
      },
    };
    const f = await setup(fakeBridge(busy));
    expect(f.target.kind).toBe('live');
    const hash0 = await base.celHash();
    const map = await call(f, 'draw_pixel_map', { rows: ['KK'], legend: { K: '#080808' }, x: 4, y: 4 });
    expect(map.isError).toBe(true);
    expect(map.text).toBe(BRIDGE_BUSY_MESSAGE);
    expect(map.body).toEqual({ ok: false, error: BRIDGE_BUSY_MESSAGE });
    const stroke = await call(f, 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }] });
    expect(stroke.isError).toBe(true);
    expect(stroke.text).toBe(BRIDGE_BUSY_MESSAGE);
    expect(stroke.body).toEqual({ ok: false, error: BRIDGE_BUSY_MESSAGE });
    expect(await base.celHash()).toBe(hash0);
    expect((await base.summary()).undoDepth).toBe(0);
  });

  it('src/mcp/tools-draw.ts의 kit.fail 호출은 모두 마지막 인자로 acq를 넘긴다(파일 검색, acquire 앞 실패 없음)', () => {
    const src = readFileSync(path.join(PROJECT_ROOT, 'src', 'mcp', 'tools-draw.ts'), 'utf8');
    // 문자열·주석 안 괄호를 건너뛰며 kit.fail( … )의 인자 텍스트를 잘라 낸다
    const callArgs: string[] = [];
    let from = 0;
    for (;;) {
      const at = src.indexOf('kit.fail(', from);
      if (at < 0) break;
      const lineStart = src.lastIndexOf('\n', at) + 1;
      from = at + 'kit.fail('.length;
      // 주석 줄의 kit.fail(문구, acq) 설명은 호출이 아니다
      if (/^\s*(\/\/|\*)/.test(src.slice(lineStart, at))) continue;
      let depth = 1;
      let i = from;
      while (i < src.length && depth > 0) {
        const ch = src[i];
        if (ch === "'" || ch === '"' || ch === '`') {
          i = src.indexOf(ch, i + 1);
          if (i < 0) throw new Error(`닫는 따옴표 없음: ${src.slice(at, at + 80)}`);
        } else if (ch === '(') depth++;
        else if (ch === ')') depth--;
        i++;
      }
      callArgs.push(src.slice(from, i - 1));
    }
    expect(callArgs.length).toBeGreaterThanOrEqual(20);
    for (const a of callArgs) {
      expect(a.trim().replace(/,$/, '').trimEnd(), a).toMatch(/,\s*acq$/);
    }
    // acquire는 withTarget 한 곳에서만 부르고, 처리 함수는 모두 그 도우미를 거친다
    expect(src.match(/router\.acquire\(/g) ?? []).toHaveLength(1);
    expect(src.match(/withTarget\('/g) ?? []).toHaveLength(7);
  });
});
