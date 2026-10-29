// qa-inspector 확인용 테스트(tools-draw 1회차). 구현 담당 테스트와 따로 수용 기준과 경계 경우를 다시 검사한다.
// 기대값은 수용 기준 문장과 손으로 센 화소 격자에서 옮겼고 구현 코드의 계산을 쓰지 않는다.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { drawTools } from '../../src/mcp/tools-draw';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { EditorTarget, McpToolName } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});

async function setup(): Promise<{ client: Client; t: EditorTarget }> {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(path.join(TMP, 'qa-tools-draw-'));
  const router = targetRouterApi.create({ bridge: null, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  drawTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { client, t: router.acquire('editor_status').target };
}

async function call(client: Client, name: McpToolName, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const parts = Array.isArray(r.content) ? r.content : [];
  const text = parts.map((c) => (typeof c === 'object' && c !== null && 'text' in c ? String(c.text) : '')).join('\n');
  const sc = r.structuredContent;
  const body: Record<string, unknown> = typeof sc === 'object' && sc !== null ? { ...sc } : {};
  return { isError: r.isError === true, text, body };
}

async function grid(t: EditorTarget, x0: number, y0: number, w: number, h: number, legend: Record<string, string>) {
  const back = new Map(Object.entries({ '.': '#00000000', ...legend }).map(([k, v]) => [v, k]));
  const rows: string[] = [];
  for (let j = 0; j < h; j++) {
    let s = '';
    for (let i = 0; i < w; i++) {
      const hex = await t.getPixel(x0 + i, y0 + j);
      s += hex === null ? '!' : (back.get(hex) ?? '?');
    }
    rows.push(s);
  }
  return rows;
}

describe('probe: 정의 크기·설명 길이', () => {
  it('묶음 정의 크기, 도구 설명 평균·최소, 매개변수 설명 길이를 잰다', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const descLens = tools.map((x) => [x.name, (x.description ?? '').length] as const);
    const paramLens: [string, number][] = [];
    for (const x of tools) {
      for (const [k, p] of Object.entries(x.inputSchema.properties ?? {})) {
        paramLens.push([`${x.name}.${k}`, String(Object(p).description ?? '').length]);
      }
    }
    const avg = descLens.reduce((s, [, n]) => s + n, 0) / descLens.length;
    const pavg = paramLens.reduce((s, [, n]) => s + n, 0) / paramLens.length;
    const report = { size, budget: MCP_TOOL_JSON_BUDGET.draw, avg, descLens, pavg, paramMax: Math.max(...paramLens.map(([, n]) => n)) };
    writeFileSync(path.join(TMP, 'qa-tools-draw-sizes.json'), JSON.stringify({ report, effectOutline: tools.find((x) => x.name === 'effect_outline')?.inputSchema, toolSet: tools.find((x) => x.name === 'tool_set')?.inputSchema }, null, 2));
    expect(size).toBeLessThanOrEqual(11600);
    for (const [n, len] of descLens) expect(len, n).toBeGreaterThanOrEqual(100);
  });
});

describe('probe: selection_edit move 경계', () => {
  it('(0,0)을 포함하지 않는 선택 영역을 음수 dx·dy로 옮겨도 선택 안 화소만 옮겨지고 한 단계로 되돌아간다', async () => {
    const { client, t } = await setup();
    await t.drawPixelMap({ rows: ['AB', 'CD'], legend: { A: '#080808', B: '#f8f8f8', C: '#08f8f8', D: '#c808f8' }, x: 10, y: 10 });
    await t.drawPixelMap({ rows: ['Z'], legend: { Z: '#30a050' }, x: 0, y: 0 });
    expect((await call(client, 'selection_edit', { op: 'set', x: 10, y: 10, width: 2, height: 2 })).isError).toBe(false);
    const depth0 = (await t.summary()).undoDepth;
    const hash0 = await t.celHash();
    const r = await call(client, 'selection_edit', { op: 'move', dx: -3, dy: -2 });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.selection).toEqual({ x: 7, y: 8, w: 2, h: 2 });
    // x 6~12, y 7~12
    expect(await grid(t, 6, 7, 7, 6, { A: '#080808', B: '#f8f8f8', C: '#08f8f8', D: '#c808f8' })).toEqual([
      '.......',
      '.AB....',
      '.CD....',
      '.......',
      '.......',
      '.......',
    ]);
    // 선택 밖 화소 (0,0)은 그대로
    expect(await t.getPixel(0, 0)).toBe('#30a050');
    expect((await t.summary()).undoDepth).toBe(depth0 + 1);
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await t.celHash()).toBe(hash0);
  });

  it('dx 31(=W−1)은 받고 dx -31·dy 31 조합도 받는다', async () => {
    const { client, t } = await setup();
    await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 31, y: 0 });
    const r = await call(client, 'selection_edit', { op: 'move', dx: -31, dy: 31 });
    expect(r.isError, r.text).toBe(false);
    expect(await t.getPixel(0, 31)).toBe('#080808');
    expect(await t.getPixel(31, 0)).toBe('#00000000');
    const far = await call(client, 'selection_edit', { op: 'move', dx: 0, dy: -32 });
    expect(far.isError).toBe(true);
    expect(far.text).toContain('31');
  });
});

describe('probe: draw_pixel_map 경계', () => {
  it('범례 키 길이가 2이면 isError이고 셀이 그대로다', async () => {
    const { client, t } = await setup();
    const h0 = await t.celHash();
    const r = await call(client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#080808', KK: '#f8f8f8' } });
    expect(r.isError).toBe(true);
    expect(await t.celHash()).toBe(h0);
  });
  it('숨긴 레이어에 칠하면 isError이고 문구가 있다', async () => {
    const { client, t } = await setup();
    const s = await t.summary();
    expect((await t.run({ type: 'layer.setProps', layerId: s.layers[0].id, props: { visible: false } })).ok).toBe(true);
    const r = await call(client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
    expect(r.isError).toBe(true);
    expect(r.text.length).toBeGreaterThan(5);
  });
});

describe('probe: draw_stroke 실행 취소 단위', () => {
  it('layer·frame·color를 모두 바꾸며 그은 획도 실행 취소 기록이 하나만 는다', async () => {
    const { client, t } = await setup();
    expect((await t.run({ type: 'layer.add' })).ok).toBe(true);
    expect((await t.run({ type: 'frame.add' })).ok).toBe(true);
    const s = await t.summary();
    expect((await t.run({ type: 'layer.select', layerId: s.layers[0].id })).ok).toBe(true);
    expect((await t.run({ type: 'frame.select', index: 0 })).ok).toBe(true);
    const d0 = (await t.summary()).undoDepth;
    const r = await call(client, 'draw_stroke', {
      tool: 'line',
      points: [{ x: 0, y: 0 }, { x: 3, y: 3 }],
      color: '#c808f8',
      layer: 1,
      frame: 1,
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.undoDepth).toBe(d0 + 1);
    expect(r.body.activeLayerIndex).toBe(1);
    expect(r.body.activeFrame).toBe(1);
    for (let i = 0; i < 4; i++) expect(await t.getPixel(i, i, { layer: 1, frame: 1 })).toBe('#c808f8');
    expect(await t.colorCounts({ layer: 1, frame: 1 })).toEqual({ '#c808f8': 4 });
    expect(await t.colorCounts({ layer: 0, frame: 0 })).toEqual({});
  });
  it('대각선 펜 획의 알파는 0 또는 255뿐이다', async () => {
    const { client, t } = await setup();
    await call(client, 'draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }, { x: 31, y: 20 }], color: '#080808' });
    const a = await t.alphaStats();
    expect(a).toBeDefined();
    const counts = await t.colorCounts();
    expect(Object.keys(counts)).toEqual(['#080808']);
  });
});

describe('probe: effect 경계', () => {
  it("effect_replace_color '#ABCDEF'와 '#abcdefff'는 같은 색이라 isError이고 효과 설정이 그대로다", async () => {
    const { client, t } = await setup();
    const e0 = (await t.summary()).effects;
    const r = await call(client, 'effect_replace_color', { from: '#ABCDEF', to: '#abcdefff' });
    expect(r.isError).toBe(true);
    expect((await t.summary()).effects).toEqual(e0);
  });
  it('선택 영역이 있으면 effect_outline이 그 안만 칠한다', async () => {
    const { client, t } = await setup();
    await t.drawPixelMap({ rows: ['W'], legend: { W: '#f8f8f8' }, x: 5, y: 5 });
    await call(client, 'selection_edit', { op: 'set', x: 5, y: 4, width: 2, height: 3 });
    const r = await call(client, 'effect_outline', { color: '#080808' });
    expect(r.isError, r.text).toBe(false);
    // 선택 x 5~6, y 4~6 안의 4이웃 외곽선: (5,4), (6,5), (5,6). (4,5)는 선택 밖
    expect(await grid(t, 3, 3, 5, 5, { W: '#f8f8f8', K: '#080808' })).toEqual(['.....', '..K..', '..WK.', '..K..', '.....']);
  });
  it('effect_outline 인자 없이 부르면 지금 설정으로 적용하고 실행 취소 기록이 하나 는다', async () => {
    const { client, t } = await setup();
    await t.drawPixelMap({ rows: ['W'], legend: { W: '#f8f8f8' }, x: 5, y: 5 });
    const d0 = (await t.summary()).undoDepth;
    const r = await call(client, 'effect_outline', {});
    expect(r.isError, r.text).toBe(false);
    expect(r.body.undoDepth).toBe(d0 + 1);
    expect(await t.colorCounts()).toEqual({ '#f8f8f8': 1, '#080808': 4 });
  });
});

describe('probe: tool_set 설명과 실제 도구 동작', () => {
  it('brushSize 3은 사각형·타원 테두리에도 적용된다(설명은 펜·지우개·직선만 적었다)', async () => {
    const { client, t } = await setup();
    await call(client, 'tool_set', { brushSize: 3 });
    const r = await call(client, 'draw_stroke', { tool: 'rect', points: [{ x: 5, y: 5 }, { x: 15, y: 15 }], color: '#080808' });
    expect(r.isError, r.text).toBe(false);
    const n = (await t.colorCounts())['#080808'];
    writeFileSync(path.join(TMP, 'qa-tools-draw-rect-brush3.txt'), String(n));
    // 크기 1 테두리라면 11×11 사각형 테두리 40화소다
    expect(n).toBeGreaterThan(40);
  });
});
