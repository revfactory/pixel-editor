// tools-read 수용 기준 검사. SDK Client를 InMemoryTransport로 서버에 잇고 헤드리스 대상에서 도구를 부른다.
// 기대 격자·색·수치는 결과를 직접 적고, 결과 JSON과 함께 같은 대상의 getPixel·celHash·colorCounts·summary로 확인한다.
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트마다 지운다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../core/types';
import { PXE_HOOK_VERSION } from '../debug/types';
import { base64Api } from '../io/base64';
import { pngApi } from '../io/png';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { toolKit } from './tool-kit';
import { readTools } from './tools-read';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_GROUPS, MCP_TOOL_INFO, MCP_TOOL_JSON_BUDGET } from './types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolName, TargetRouter } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const LIVE_URL = 'http://localhost:5180/';

interface Fixture {
  readonly client: Client;
  readonly router: TargetRouter;
  /** 도구가 쓰는 것과 같은 대상. 준비 그림과 결과 확인에 쓴다 */
  readonly target: EditorTarget;
  readonly registered: readonly McpToolName[];
  /** createHeadless가 불린 횟수 */
  headlessCreated(): number;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const done = cleanups.pop();
    if (done !== undefined) await done();
  }
});

/** headless를 주면 라우터가 헤드리스 대상을 만들 때 그것을 쓴다(대상이 바뀌기 전에 헤드리스 문서를 준비할 때) */
async function setup(bridge: BridgeServer | null = null, headless?: EditorTarget): Promise<Fixture> {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(path.join(TMP_BASE, 'tools-read-'));
  let created = 0;
  const router = targetRouterApi.create({
    bridge,
    createHeadless: () => {
      created += 1;
      return headless ?? headlessTargetApi.create();
    },
  });
  const files = mcpFilesApi.create(dir);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const registered = readTools.register(server, { router, files, kit: toolKit });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-read-test', version: '1' });
  await client.connect(clientSide);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const target = router.acquire('editor_status').target;
  return { client, router, target, registered, headlessCreated: () => created };
}

async function call(f: Fixture, name: McpToolName, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return CallToolResultSchema.parse(await f.client.callTool({ name, arguments: args }));
}

/** content[i]가 text면 그 글자, 아니면 실패 */
function textAt(r: CallToolResult, i: number): string {
  const c = r.content[i];
  if (c === undefined || c.type !== 'text') throw new Error(`content[${i}]가 text가 아니다: ${JSON.stringify(c)}`);
  return c.text;
}

/** 실패 결과의 문구 */
function errorText(r: CallToolResult): string {
  expect(r.isError).toBe(true);
  return textAt(r, 0);
}

function body(r: CallToolResult): Record<string, unknown> {
  expect(r.isError ?? false).toBe(false);
  if (r.structuredContent === undefined) throw new Error('structuredContent가 없다');
  return r.structuredContent;
}

/** 이미지 결과의 PNG를 해독한다 */
function decodeImage(r: CallToolResult): PixelBuffer {
  const c = r.content[0];
  if (c === undefined || c.type !== 'image') throw new Error(`content[0]이 image가 아니다: ${JSON.stringify(c)}`);
  expect(c.mimeType).toBe('image/png');
  return pngApi.decode(base64Api.decode(c.data));
}

function rgbaAt(buf: PixelBuffer, x: number, y: number): number[] {
  const p = (y * buf.width + x) * 4;
  return [buf.data[p], buf.data[p + 1], buf.data[p + 2], buf.data[p + 3]];
}

async function newDoc(t: EditorTarget, width: number, height: number): Promise<void> {
  const r = await t.run({ type: 'document.new', options: { width, height } });
  expect(r.ok).toBe(true);
}

async function addFrames(t: EditorTarget, count: number): Promise<void> {
  for (let i = 0; i < count; i++) expect((await t.run({ type: 'frame.add' })).ok).toBe(true);
}

/** (2,3)부터 X자 3×3을 '#080808'로 칠한다(수용 기준의 준비 그림) */
async function drawX(t: EditorTarget): Promise<void> {
  const r = await t.drawPixelMap({ rows: ['K.K', '.K.', 'K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 });
  expect(r).toEqual({ ok: true, changed: 5 });
}

/** target()이 헤드리스 엔진을 감싼 실시간 대상을 돌려주는 가짜 브리지 */
function fakeBridge(live: EditorTarget): BridgeServer {
  return {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => [{ id: 1, pageUrl: LIVE_URL, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true }],
    target: () => live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
}

interface ToggleBridge {
  readonly bridge: BridgeServer;
  /** 호환 탭이 연결된 상태로 바꾼다 */
  attach(): void;
  /** 탭 연결이 끊긴 상태로 바꾼다(라우터는 auto에서 헤드리스로 돌아간다) */
  detach(): void;
}

/** 실시간 탭을 붙였다 뗐다 할 수 있는 가짜 브리지. 붙였다 뗄 때마다 다음 도구 호출이 대상이 바뀐 첫 호출이다 */
function toggleBridge(live: EditorTarget, attachedAtStart: boolean): ToggleBridge {
  let attached = attachedAtStart;
  const tab: LiveTab = { id: 1, pageUrl: LIVE_URL, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true };
  const bridge: BridgeServer = {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => (attached ? [tab] : []),
    target: () => (attached ? live : null),
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return {
    bridge,
    attach: () => {
      attached = true;
    },
    detach: () => {
      attached = false;
    },
  };
}

function liveEngineTarget(): EditorTarget {
  return headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
}

/** router.ts가 실시간 → 헤드리스로 바뀐 첫 호출에 주는 문구의 앞부분 */
const TO_HEADLESS = '호환되는 브라우저 탭 연결이 없어져 이번 호출부터 서버 안의 헤드리스 에디터를 고친다.';
/** 헤드리스 → 실시간으로 바뀐 첫 호출에 주는 문구의 앞부분 */
const TO_LIVE = `브라우저 탭(${LIVE_URL})이 연결되어 이번 호출부터 그 탭의 문서를 실시간으로 고친다.`;

/**
 * 대상이 바뀐 첫 호출의 실패 결과를 계약(McpToolKit.fail 주석) 모양대로 확인하고 두 부분을 돌려준다:
 * isError, content는 '대상이 바뀌었다: {switched}\n이번 호출은 실패했다: {message}' 하나, structuredContent {ok: false, error: 같은 문구, targetSwitched}
 */
function switchedFailure(r: CallToolResult): { switched: string; message: string } {
  expect(r.isError).toBe(true);
  const sc = r.structuredContent;
  if (sc === undefined) throw new Error('structuredContent가 없다');
  const switched = sc.targetSwitched;
  if (typeof switched !== 'string') throw new Error(`targetSwitched가 문자열이 아니다: ${JSON.stringify(sc)}`);
  expect(r.content).toHaveLength(1);
  const text = textAt(r, 0);
  const head = `대상이 바뀌었다: ${switched}\n이번 호출은 실패했다: `;
  expect(text.startsWith(head), text).toBe(true);
  expect(sc).toEqual({ ok: false, error: text, targetSwitched: switched });
  return { switched, message: text.slice(head.length) };
}

// ─────────────────────────────────────────────────────────────
// 등록과 정의
// ─────────────────────────────────────────────────────────────

describe('등록과 도구 정의', () => {
  it("listTools()의 도구 이름 집합이 MCP_TOOL_GROUPS['read']와 같고(4개), register가 돌려준 배열도 같다", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(['cel_inspect', 'pixel_read', 'read_pixel_map', 'view_image']);
    expect(names).toEqual([...MCP_TOOL_GROUPS.read].sort());
    expect([...f.registered].sort()).toEqual([...MCP_TOOL_GROUPS.read].sort());
    expect(f.registered).toHaveLength(4);
    expect(readTools.id).toBe('read');
  });

  it("모든 도구의 inputSchema.type이 'object'이고 최상위에 anyOf·oneOf가 없으며 모든 properties에 description이 있다. 도구 description은 100자 이상이다. title이 MCP_TOOL_INFO의 title이고, annotations가 readOnly 도구는 readOnlyHint true, 나머지는 destructiveHint가 MCP_TOOL_INFO의 destructive 값이다", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    expect(tools).toHaveLength(4);
    for (const tool of tools) {
      const name = MCP_TOOL_GROUPS.read.find((n) => n === tool.name);
      if (name === undefined) throw new Error(`묶음에 없는 도구: ${tool.name}`);
      const schema: Record<string, unknown> = tool.inputSchema;
      expect(schema.type, tool.name).toBe('object');
      expect(schema.anyOf, tool.name).toBeUndefined();
      expect(schema.oneOf, tool.name).toBeUndefined();
      const props = tool.inputSchema.properties ?? {};
      expect(Object.keys(props).length, tool.name).toBeGreaterThan(0);
      for (const [key, prop] of Object.entries(props)) {
        expect(typeof prop === 'object' && prop !== null && 'description' in prop, `${tool.name}.${key}`).toBe(true);
        if (typeof prop === 'object' && prop !== null && 'description' in prop) {
          expect(typeof prop.description, `${tool.name}.${key}`).toBe('string');
        }
      }
      expect((tool.description ?? '').length, tool.name).toBeGreaterThanOrEqual(100);
      expect(tool.title, tool.name).toBe(MCP_TOOL_INFO[name].title);
      const info = MCP_TOOL_INFO[name];
      if (info.readOnly) expect(tool.annotations, tool.name).toEqual({ readOnlyHint: true });
      else expect(tool.annotations, tool.name).toEqual({ destructiveHint: info.destructive });
    }
    // 네 도구 모두 계약에서 readOnly다
    expect(tools.map((t) => t.annotations)).toEqual([
      { readOnlyHint: true },
      { readOnlyHint: true },
      { readOnlyHint: true },
      { readOnlyHint: true },
    ]);
  });

  it('pixel_read의 points 항목 x·y에도 description과 0~511 범위가 있다', async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const pr = tools.find((t) => t.name === 'pixel_read');
    expect(pr?.inputSchema.properties?.points).toMatchObject({
      type: 'array',
      minItems: 1,
      maxItems: 256,
      items: {
        type: 'object',
        properties: {
          x: { type: 'integer', minimum: 0, maximum: 511, description: 'x(0부터)' },
          y: { type: 'integer', minimum: 0, maximum: 511 },
        },
      },
    });
  });

  it("JSON.stringify((await client.listTools()).tools, null, 2).length가 MCP_TOOL_JSON_BUDGET['read'] 이하다", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.read);
    expect(MCP_TOOL_JSON_BUDGET.read).toBe(6400);
  });

  it('src/mcp/tools-read.ts에 다른 tools-*.ts import와 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const source = readFileSync(new URL('./tools-read.ts', import.meta.url), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source).toContain('export const readTools');
    expect(source.match(/from\s+['"]\.\/tools-[^'"]*['"]/g)).toBeNull();
    expect(source.match(/import\s*\(\s*['"]\.\/tools-/g)).toBeNull();
    expect(source.match(/console\s*\.\s*(log|info|debug)\b/g)).toBeNull();
  });

  it("view_image 설명에 'maxSize'와 'grid: false'가 있다(listTools 결과)", async () => {
    const f = await setup();
    const { tools } = await f.client.listTools();
    const description = tools.find((t) => t.name === 'view_image')?.description ?? '';
    expect(description).toContain('maxSize');
    expect(description).toContain('grid: false');
    // 여러 프레임일 때 쓸 값이 함께 있다(MCP 검토 문제 4)
    expect(description).toContain('프레임이 여러 개면 maxSize: 1024, grid: false를 주면 세부가 또렷하다.');
  });

  it('(B42 정적 확인) 각 처리 함수에서 router.acquire 뒤의 kit.fail 호출은 모두 acq를 넘기고, 나머지 처리는 kit.afterAcquire로 감싼다', () => {
    const source = readFileSync(new URL('./tools-read.ts', import.meta.url), 'utf8');
    const blocks = source.split('server.registerTool(').slice(1);
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      const name = /^\s*'([a-z_]+)'/.exec(block)?.[1] ?? '?';
      const at = block.indexOf('router.acquire(');
      expect(at, name).toBeGreaterThan(0);
      const after = block.slice(at);
      expect(after, name).toMatch(/^router\.acquire\('[a-z_]+'\);\s*return kit\.afterAcquire\(acq, async \(\) => \{/);
      const fails = after.match(/kit\.fail\(/g) ?? [];
      // 문장 하나(; 전까지) 안에서 끝 인자가 acq인 호출
      const withAcq = after.match(/kit\.fail\([^;]*?,\s*acq\s*\)/g) ?? [];
      expect(fails.length, name).toBeGreaterThan(0);
      expect(withAcq.length, name).toBe(fails.length);
      // acquire 앞의 kit.fail은 acq를 넘기지 않는다(아직 없다)
      expect(block.slice(0, at), name).not.toMatch(/kit\.fail\([^;]*?,\s*acq\s*\)/);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// read_pixel_map
// ─────────────────────────────────────────────────────────────

describe('read_pixel_map', () => {
  it("대상 함수로 (2,3)부터 ['K.K', '.K.', 'K.K']를 '#080808'로 칠한 뒤 read_pixel_map {x: 2, y: 3, width: 3, height: 3}은 rect {x: 2, y: 3, w: 3, h: 3}, rows ['A.A', '.A.', 'A.A'], legend {A: '#080808', '.': '#00000000'}, truncatedFrom null이고, content[0].text를 JSON.parse한 값이 structuredContent와 같다", async () => {
    const f = await setup();
    await drawX(f.target);
    const r = await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3 });
    expect(body(r)).toEqual({
      ok: true,
      target: 'headless',
      rect: { x: 2, y: 3, w: 3, h: 3 },
      rows: ['A.A', '.A.', 'A.A'],
      legend: { A: '#080808', '.': '#00000000' },
      truncatedFrom: null,
    });
    expect(r.content).toHaveLength(1);
    expect(JSON.parse(textAt(r, 0))).toEqual(r.structuredContent);
    // 결과 JSON만 믿지 않고 대상에서 같은 칸을 직접 읽는다
    expect(await f.target.getPixel(2, 3)).toBe('#080808');
    expect(await f.target.getPixel(3, 3)).toBe('#00000000');
    expect(await f.target.getPixel(3, 4)).toBe('#080808');
  });

  it('읽은 rows·legend를 그대로 drawPixelMap에 넣으면 같은 화소가 된다(바뀐 화소 0)', async () => {
    const f = await setup();
    await drawX(f.target);
    const r = body(await call(f, 'read_pixel_map', { x: 1, y: 2, width: 5, height: 5 }));
    expect(r.rows).toEqual(['.....', '.A.A.', '..A..', '.A.A.', '.....']);
    const hashBefore = await f.target.celHash();
    const rows: string[] = [];
    if (Array.isArray(r.rows)) for (const row of r.rows) if (typeof row === 'string') rows.push(row);
    const again = await f.target.drawPixelMap({ rows, legend: { A: '#080808', '.': '#00000000' }, x: 1, y: 2 });
    expect(again).toEqual({ ok: true, changed: 0 });
    expect(await f.target.celHash()).toBe(hashBefore);
  });

  it("256×256 문서에서 read_pixel_map {}은 rect 64×64, truncatedFrom {x: 0, y: 0, w: 256, h: 256}, hint에 '64'가 있고 content[0].text 길이가 20,000 이하다. 32×32에서 {x: 40}은 isError이고 문구에 '32×32'가 있다. {layer: 3}은 isError이고 문구에 \"0 '\"이 있다", async () => {
    const f = await setup();
    await newDoc(f.target, 256, 256);
    // 읽는 범위 안쪽 끝(63,63)과 바로 바깥(64,0)에 점을 찍어 경계를 확인한다
    expect((await f.target.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 63, y: 63 })).ok).toBe(true);
    expect((await f.target.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 64, y: 0 })).ok).toBe(true);
    const r = await call(f, 'read_pixel_map', {});
    const b = body(r);
    expect(b.rect).toEqual({ x: 0, y: 0, w: 64, h: 64 });
    expect(b.truncatedFrom).toEqual({ x: 0, y: 0, w: 256, h: 256 });
    expect(b.hint).toBe(
      '한 번에 64×64까지만 읽어 요청 영역 256×256 중 (0, 0)부터 64×64만 읽었다. 나머지는 x 64 또는 y 64부터 다시 읽는다: ' +
        '오른쪽은 {x: 64, y: 0, width: 192, height: 256}, 아래는 {x: 0, y: 64, width: 64, height: 192}.',
    );
    expect(String(b.hint)).toContain('64');
    expect(Array.isArray(b.rows) ? b.rows.length : -1).toBe(64);
    if (!Array.isArray(b.rows)) throw new Error('rows가 배열이 아니다');
    expect(b.rows[0]).toBe('.'.repeat(64));
    expect(b.rows[63]).toBe(`${'.'.repeat(63)}A`);
    expect(b.legend).toEqual({ '.': '#00000000', A: '#080808' });
    expect(textAt(r, 0).length).toBeLessThanOrEqual(20000);

    // hint가 알려 준 오른쪽 인자로 다시 읽으면 (64,0)의 점이 첫 칸에 나온다
    const right = body(await call(f, 'read_pixel_map', { x: 64, y: 0, width: 192, height: 256 }));
    expect(right.rect).toEqual({ x: 64, y: 0, w: 64, h: 64 });
    expect(right.truncatedFrom).toEqual({ x: 64, y: 0, w: 192, h: 256 });
    if (!Array.isArray(right.rows)) throw new Error('rows가 배열이 아니다');
    expect(right.rows[0]).toBe(`A${'.'.repeat(63)}`);

    await newDoc(f.target, 32, 32);
    const outside = errorText(await call(f, 'read_pixel_map', { x: 40 }));
    expect(outside).toContain('32×32');
    expect(outside).toBe('읽을 영역 왼쪽 위 (40, 0)이 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)');

    const noLayer = errorText(await call(f, 'read_pixel_map', { layer: 3 }));
    expect(noLayer).toContain("0 '");
    expect(noLayer.startsWith('레이어 3이 없다. 있는 레이어(0이 맨 아래): 0 \'')).toBe(true);
  });

  it('가로만 잘린 128×16 문서의 {}은 hint가 오른쪽(x 64)만 알린다', async () => {
    const f = await setup();
    await newDoc(f.target, 128, 16);
    const b = body(await call(f, 'read_pixel_map', {}));
    expect(b.rect).toEqual({ x: 0, y: 0, w: 64, h: 16 });
    expect(b.truncatedFrom).toEqual({ x: 0, y: 0, w: 128, h: 16 });
    expect(b.hint).toBe(
      '한 번에 64×64까지만 읽어 요청 영역 128×16 중 (0, 0)부터 64×16만 읽었다. 나머지는 x 64부터 다시 읽는다: ' +
        '오른쪽은 {x: 64, y: 0, width: 64, height: 16}.',
    );
    // 세로만 잘린 경우는 아래만 알린다(16×100, y 10부터)
    await newDoc(f.target, 16, 100);
    const tall = body(await call(f, 'read_pixel_map', { y: 10 }));
    expect(tall.rect).toEqual({ x: 0, y: 10, w: 16, h: 64 });
    expect(tall.truncatedFrom).toEqual({ x: 0, y: 10, w: 16, h: 90 });
    expect(tall.hint).toBe(
      '한 번에 64×64까지만 읽어 요청 영역 16×90 중 (0, 10)부터 16×64만 읽었다. 나머지는 y 74부터 다시 읽는다: ' +
        '아래는 {x: 0, y: 74, width: 16, height: 26}.',
    );
  });

  it('요청 영역이 64×64 이하이면 hint를 넣지 않고, 1×1 문서의 {}은 rows [\'.\']다', async () => {
    const f = await setup();
    await newDoc(f.target, 1, 1);
    const b = body(await call(f, 'read_pixel_map', {}));
    expect(b).toEqual({
      ok: true,
      target: 'headless',
      rect: { x: 0, y: 0, w: 1, h: 1 },
      rows: ['.'],
      legend: { '.': '#00000000' },
      truncatedFrom: null,
    });
    expect('hint' in b).toBe(false);
  });

  it("source 'composite'는 숨긴 레이어를 빼고 읽고, layer와 함께 주면 isError다. 없는 frame은 프레임 범위 문구다", async () => {
    const f = await setup();
    await drawX(f.target);
    expect((await f.target.run({ type: 'layer.add' })).ok).toBe(true);
    // 위 레이어(1)에 가운데를 시안으로 덮는다
    expect((await f.target.drawPixelMap({ rows: ['C'], legend: { C: '#08f8f8' }, x: 3, y: 4 })).ok).toBe(true);
    const shown = body(await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3, source: 'composite' }));
    // '#08f8f8'은 기본 팔레트 8번이라 I다
    expect(shown.rows).toEqual(['A.A', '.I.', 'A.A']);
    expect(shown.legend).toEqual({ A: '#080808', '.': '#00000000', I: '#08f8f8' });

    const s = await f.target.summary();
    expect((await f.target.run({ type: 'layer.setProps', layerId: s.layers[1].id, props: { visible: false } })).ok).toBe(true);
    const hidden = body(await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3, source: 'composite' }));
    expect(hidden.rows).toEqual(['A.A', '.A.', 'A.A']);
    // 숨긴 레이어 셀 자체는 layer로 읽을 수 있다
    const cel = body(await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3, layer: 1 }));
    expect(cel.rows).toEqual(['...', '.I.', '...']);

    const both = errorText(await call(f, 'read_pixel_map', { layer: 0, source: 'composite' }));
    expect(both).toContain("source 'composite'는 layer를 받지 않는다");
    expect(errorText(await call(f, 'read_pixel_map', { frame: 1 }))).toBe('프레임 1이 없다. 프레임은 0~0이다(모두 1개)');
  });

  it('스키마 범위 밖 width 0은 처리 함수 전에 isError다', async () => {
    const f = await setup();
    const r = await call(f, 'read_pixel_map', { width: 0 });
    expect(r.isError).toBe(true);
    expect(textAt(r, 0)).toContain('width');
  });
});

// ─────────────────────────────────────────────────────────────
// pixel_read
// ─────────────────────────────────────────────────────────────

describe('pixel_read', () => {
  it("pixel_read {points: [{x: 2, y: 3}, {x: 3, y: 3}]}은 pixels [{x: 2, y: 3, color: '#080808'}, {x: 3, y: 3, color: '#00000000'}]이다. {points: [{x: 32, y: 0}]}은 isError이고 문구에 'points[0]'과 '0~31'이 있다. 위 레이어를 숨기면 source 'composite'에서 그 레이어의 색이 보이지 않는다", async () => {
    const f = await setup();
    await drawX(f.target);
    const b = body(
      await call(f, 'pixel_read', {
        points: [
          { x: 2, y: 3 },
          { x: 3, y: 3 },
        ],
      }),
    );
    expect(b).toEqual({
      ok: true,
      target: 'headless',
      source: 'cel',
      pixels: [
        { x: 2, y: 3, color: '#080808' },
        { x: 3, y: 3, color: '#00000000' },
      ],
    });

    const outside = errorText(await call(f, 'pixel_read', { points: [{ x: 32, y: 0 }] }));
    expect(outside).toContain('points[0]');
    expect(outside).toContain('0~31');
    expect(outside).toBe('points[0] (32, 0)이 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)');
    // 몇 번째 점인지 문구에 들어간다
    const second = errorText(await call(f, 'pixel_read', { points: [{ x: 0, y: 0 }, { x: 0, y: 32 }] }));
    expect(second).toContain('points[1] (0, 32)');

    // 위 레이어(1)에 (2,3)을 시안으로 덮는다
    expect((await f.target.run({ type: 'layer.add' })).ok).toBe(true);
    expect((await f.target.drawPixelMap({ rows: ['C'], legend: { C: '#08f8f8' }, x: 2, y: 3 })).ok).toBe(true);
    const shown = body(await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }], source: 'composite' }));
    expect(shown.pixels).toEqual([{ x: 2, y: 3, color: '#08f8f8' }]);
    expect(await f.target.getCompositePixel(2, 3)).toBe('#08f8f8');

    const s = await f.target.summary();
    expect((await f.target.run({ type: 'layer.setProps', layerId: s.layers[1].id, props: { visible: false } })).ok).toBe(true);
    const hidden = body(await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }], source: 'composite' }));
    expect(hidden).toEqual({ ok: true, target: 'headless', source: 'composite', pixels: [{ x: 2, y: 3, color: '#080808' }] });
    expect(await f.target.getCompositePixel(2, 3)).toBe('#080808');
    // 셀 읽기는 숨김과 관계없이 그 레이어 값이다
    const cel = body(await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }], layer: 1 }));
    expect(cel.pixels).toEqual([{ x: 2, y: 3, color: '#08f8f8' }]);
    const low = body(await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }], layer: 0 }));
    expect(low.pixels).toEqual([{ x: 2, y: 3, color: '#080808' }]);
  });

  it('반투명 화소는 #rrggbbaa로, 다른 프레임은 frame으로 읽고, 없는 레이어·프레임·composite+layer는 isError다', async () => {
    const f = await setup();
    expect((await f.target.drawPixelMap({ rows: ['H'], legend: { H: '#08f8f880' }, x: 31, y: 31 })).ok).toBe(true);
    await addFrames(f.target, 1);
    // 새 프레임(1)은 비어 있다
    const b0 = body(await call(f, 'pixel_read', { points: [{ x: 31, y: 31 }], frame: 0 }));
    expect(b0.pixels).toEqual([{ x: 31, y: 31, color: '#08f8f880' }]);
    const b1 = body(await call(f, 'pixel_read', { points: [{ x: 31, y: 31 }], frame: 1 }));
    expect(b1.pixels).toEqual([{ x: 31, y: 31, color: '#00000000' }]);
    const c0 = body(await call(f, 'pixel_read', { points: [{ x: 31, y: 31 }], frame: 0, source: 'composite' }));
    expect(c0.pixels).toEqual([{ x: 31, y: 31, color: '#08f8f880' }]);

    expect(errorText(await call(f, 'pixel_read', { points: [{ x: 0, y: 0 }], layer: 1 }))).toContain("0 '");
    expect(errorText(await call(f, 'pixel_read', { points: [{ x: 0, y: 0 }], frame: 2 }))).toBe(
      '프레임 2가 없다. 프레임은 0~1이다(모두 2개)',
    );
    expect(errorText(await call(f, 'pixel_read', { points: [{ x: 0, y: 0 }], layer: 0, source: 'composite' }))).toContain(
      "source 'composite'는 layer를 받지 않는다",
    );
    // 빈 points는 스키마가 막는다
    expect((await call(f, 'pixel_read', { points: [] })).isError).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// cel_inspect
// ─────────────────────────────────────────────────────────────

describe('cel_inspect', () => {
  it("cel_inspect {}의 hash가 대상 celHash()와 같고 colors가 colorCounts()와 같으며 alpha에 알파 분포가 있다. {scope: 'document'}의 colors가 colorCounts('all')과 같고 activeFrameAlpha가 있다", async () => {
    const f = await setup();
    await drawX(f.target);
    expect((await f.target.drawPixelMap({ rows: ['H'], legend: { H: '#08f8f880' }, x: 0, y: 0 })).ok).toBe(true);

    const cel = body(await call(f, 'cel_inspect', {}));
    expect(cel.hash).toBe(await f.target.celHash());
    expect(cel.colors).toEqual(await f.target.colorCounts());
    expect(cel).toEqual({
      ok: true,
      target: 'headless',
      scope: 'cel',
      layer: 0,
      frame: 0,
      hash: await f.target.celHash(),
      // 32×32 = 1024화소 중 불투명 5, 반투명 1
      alpha: { transparent: 1018, opaque: 5, partial: 1 },
      colors: { '#080808': 5, '#08f8f880': 1 },
    });

    // 프레임을 복제하면 문서 전체 합계가 두 배다. 활성 프레임은 복제본(1)이다
    expect((await f.target.run({ type: 'frame.duplicate' })).ok).toBe(true);
    const doc = body(await call(f, 'cel_inspect', { scope: 'document' }));
    expect(doc.colors).toEqual(await f.target.colorCounts('all'));
    expect(doc).toEqual({
      ok: true,
      target: 'headless',
      scope: 'document',
      activeFrame: 1,
      colors: { '#080808': 10, '#08f8f880': 2 },
      activeFrameAlpha: { transparent: 1018, opaque: 5, partial: 1 },
    });
    expect(doc.activeFrameAlpha).toEqual(await f.target.alphaStats('composite'));
  });

  it('빈 셀은 colors {}와 모두 투명인 alpha이고, layer·frame을 주면 그 셀을 본다. 잘못된 지정과 document+layer는 isError다', async () => {
    const f = await setup();
    await drawX(f.target);
    expect((await f.target.run({ type: 'layer.add' })).ok).toBe(true);
    const empty = body(await call(f, 'cel_inspect', {}));
    expect(empty.layer).toBe(1);
    expect(empty.colors).toEqual({});
    expect(empty.alpha).toEqual({ transparent: 1024, opaque: 0, partial: 0 });
    expect(empty.hash).toBe(await f.target.celHash({ layer: 1 }));

    const low = body(await call(f, 'cel_inspect', { layer: 0, frame: 0 }));
    expect(low.layer).toBe(0);
    expect(low.colors).toEqual({ '#080808': 5 });
    expect(low.hash).toBe(await f.target.celHash({ layer: 0, frame: 0 }));
    expect(low.hash).not.toBe(empty.hash);

    expect(errorText(await call(f, 'cel_inspect', { layer: 2 }))).toContain("0 '");
    expect(errorText(await call(f, 'cel_inspect', { frame: 1 }))).toBe('프레임 1이 없다. 프레임은 0~0이다(모두 1개)');
    expect(errorText(await call(f, 'cel_inspect', { scope: 'document', layer: 0 }))).toContain(
      "scope 'document'는 layer·frame을 받지 않는다",
    );
  });
});

// ─────────────────────────────────────────────────────────────
// view_image
// ─────────────────────────────────────────────────────────────

describe('view_image', () => {
  it("32×32 한 프레임에서 view_image {}의 content[0]이 type 'image', mimeType 'image/png'이고 pngApi.decode(base64Api.decode(data))가 512×512이며 structuredContent가 {…, width: 512, height: 512, scale: 16, frames: [0]}다. 6프레임에서 {frame: 'all'}은 394×64다. {maxSize: 63}은 isError다. 512×512 6프레임에서 {frame: 'all'}은 isError이고 문구에 '2048'이 있다", async () => {
    const f = await setup();
    await drawX(f.target);
    const r = await call(f, 'view_image', {});
    expect(r.content[0]?.type).toBe('image');
    const img = decodeImage(r);
    expect([img.width, img.height]).toEqual([512, 512]);
    expect(r.structuredContent).toEqual({ ok: true, target: 'headless', width: 512, height: 512, scale: 16, frames: [0] });
    expect(JSON.parse(textAt(r, 1))).toEqual(r.structuredContent);
    // (2,3) 화소의 가운데(격자선이 아닌 곳)는 칠한 색, (3,3)은 투명이라 체커보드 색이다
    expect(rgbaAt(img, 2 * 16 + 8, 3 * 16 + 8)).toEqual([8, 8, 8, 255]);
    expect(rgbaAt(img, 3 * 16 + 8, 3 * 16 + 8)[3]).toBe(255);
    expect(rgbaAt(img, 3 * 16 + 8, 3 * 16 + 8)).not.toEqual([8, 8, 8, 255]);

    await addFrames(f.target, 5);
    expect((await f.target.summary()).frames).toHaveLength(6);
    const all = await call(f, 'view_image', { frame: 'all' });
    const strip = decodeImage(all);
    expect([strip.width, strip.height]).toEqual([394, 64]);
    expect(all.structuredContent).toEqual({ ok: true, target: 'headless', width: 394, height: 64, scale: 2, frames: [0, 1, 2, 3, 4, 5] });

    const small = await call(f, 'view_image', { maxSize: 63 });
    expect(small.isError).toBe(true);

    await newDoc(f.target, 512, 512);
    await addFrames(f.target, 5);
    const big = errorText(await call(f, 'view_image', { frame: 'all' }));
    expect(big).toContain('2048');
  });

  it("background 색·'transparent'와 layer 하나만 그리기가 이미지에 반영되고, 알 수 없는 background·없는 frame·layer는 isError다", async () => {
    const f = await setup();
    await drawX(f.target);
    // 배경 청록, 격자선 없음: 투명 화소 자리가 그 색이다
    const teal = decodeImage(await call(f, 'view_image', { background: '#081818', grid: false }));
    expect(rgbaAt(teal, 0, 0)).toEqual([8, 24, 24, 255]);
    expect(rgbaAt(teal, 2 * 16, 3 * 16)).toEqual([8, 8, 8, 255]);
    // 투명 배경은 알파 0 그대로다
    const clear = decodeImage(await call(f, 'view_image', { background: 'transparent', grid: false, maxSize: 64 }));
    expect([clear.width, clear.height]).toEqual([64, 64]);
    expect(rgbaAt(clear, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(rgbaAt(clear, 2 * 2, 3 * 2)).toEqual([8, 8, 8, 255]);

    // 위 레이어를 숨겨도 layer를 주면 그 레이어만 그린다
    expect((await f.target.run({ type: 'layer.add' })).ok).toBe(true);
    expect((await f.target.drawPixelMap({ rows: ['C'], legend: { C: '#08f8f8' }, x: 0, y: 0 })).ok).toBe(true);
    const s = await f.target.summary();
    expect((await f.target.run({ type: 'layer.setProps', layerId: s.layers[1].id, props: { visible: false } })).ok).toBe(true);
    const only = decodeImage(await call(f, 'view_image', { layer: 1, background: 'transparent', grid: false, maxSize: 64 }));
    expect(rgbaAt(only, 0, 0)).toEqual([8, 248, 248, 255]);
    expect(rgbaAt(only, 2 * 2, 3 * 2)).toEqual([0, 0, 0, 0]);
    const composite = decodeImage(await call(f, 'view_image', { background: 'transparent', grid: false, maxSize: 64 }));
    expect(rgbaAt(composite, 0, 0)).toEqual([0, 0, 0, 0]);

    expect(errorText(await call(f, 'view_image', { background: 'red' }))).toContain("'checker'");
    expect(errorText(await call(f, 'view_image', { background: '#fff' }))).toContain("'#rrggbb'");
    expect(errorText(await call(f, 'view_image', { frame: 3 }))).toBe('프레임 3이 없다. 프레임은 0~0이다(모두 1개)');
    expect(errorText(await call(f, 'view_image', { layer: 5 }))).toContain("0 '");
  });

  it("설명대로 32×32 6프레임에 {frame: 'all', maxSize: 1024, grid: false}를 주면 970×160(배율 5, 기본 394×64의 배율 2보다 크다)이고 화소 경계 칸에도 격자선이 없다", async () => {
    const f = await setup();
    await drawX(f.target);
    await addFrames(f.target, 5);
    const r = await call(f, 'view_image', { frame: 'all', maxSize: 1024, grid: false });
    const strip = decodeImage(r);
    expect([strip.width, strip.height]).toEqual([970, 160]);
    expect(r.structuredContent).toEqual({ ok: true, target: 'headless', width: 970, height: 160, scale: 5, frames: [0, 1, 2, 3, 4, 5] });
    // 프레임 0의 (2,3) 화소는 x 10~14, y 15~19다. 왼쪽 위 칸(10,15)은 격자선 자리지만 grid false라 칠한 색 그대로다
    expect(rgbaAt(strip, 10, 15)).toEqual([8, 8, 8, 255]);
    expect(rgbaAt(strip, 14, 19)).toEqual([8, 8, 8, 255]);
    // 격자선을 켜면(기본) 같은 칸이 격자선 색이 되어 칠한 색과 다르다
    const lined = decodeImage(await call(f, 'view_image', { frame: 'all', maxSize: 1024 }));
    expect([lined.width, lined.height]).toEqual([970, 160]);
    expect(rgbaAt(lined, 10, 15)).not.toEqual([8, 8, 8, 255]);
    expect(rgbaAt(lined, 12, 17)).toEqual([8, 8, 8, 255]);
  });
});

// ─────────────────────────────────────────────────────────────
// 읽기 전용과 대상
// ─────────────────────────────────────────────────────────────

describe('읽기 전용과 대상', () => {
  it('네 도구를 위 인자로 모두 부른 뒤에도 summary().revision과 undoDepth가 호출 전과 같다(읽기 전용)', async () => {
    const f = await setup();
    await drawX(f.target);
    await addFrames(f.target, 5);
    expect((await f.target.run({ type: 'frame.select', index: 0 })).ok).toBe(true);
    const before = await f.target.summary();
    const hashBefore = await f.target.celHash();
    expect(before.undoDepth).toBeGreaterThan(0);

    const results = [
      await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3 }),
      await call(f, 'read_pixel_map', {}),
      await call(f, 'read_pixel_map', { x: 40 }),
      await call(f, 'read_pixel_map', { layer: 3 }),
      await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }, { x: 3, y: 3 }] }),
      await call(f, 'pixel_read', { points: [{ x: 32, y: 0 }] }),
      await call(f, 'pixel_read', { points: [{ x: 2, y: 3 }], source: 'composite' }),
      await call(f, 'cel_inspect', {}),
      await call(f, 'cel_inspect', { scope: 'document' }),
      await call(f, 'view_image', {}),
      await call(f, 'view_image', { frame: 'all' }),
      await call(f, 'view_image', { maxSize: 63 }),
    ];
    // 성공·실패가 섞여 있어야 두 경로 모두 상태를 바꾸지 않는지 본다
    expect(results.map((r) => r.isError === true)).toEqual([false, false, true, true, false, true, false, false, false, false, false, true]);
    // 성공 결과에는 changeInfo 필드가 없다
    for (const r of results) {
      if (r.isError === true) continue;
      expect(r.structuredContent).toBeDefined();
      expect(r.structuredContent && 'revision' in r.structuredContent).toBe(false);
      expect(r.structuredContent && 'changed' in r.structuredContent).toBe(false);
    }
    const after = await f.target.summary();
    expect(after.revision).toBe(before.revision);
    expect(after.undoDepth).toBe(before.undoDepth);
    expect(after.redoDepth).toBe(before.redoDepth);
    expect(after.dirty).toBe(before.dirty);
    expect(after.activeFrame).toBe(0);
    expect(await f.target.celHash()).toBe(hashBefore);
  });

  it("호환 탭이 연결된 가짜 브리지에서는 target 'live'로 그 탭의 문서를 읽고 헤드리스 엔진을 만들지 않는다", async () => {
    const live = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
    const f = await setup(fakeBridge(live));
    expect(f.target).toBe(live);
    await drawX(live);
    const b = body(await call(f, 'read_pixel_map', { x: 2, y: 3, width: 3, height: 3 }));
    expect(b.target).toBe('live');
    expect(b.rows).toEqual(['A.A', '.A.', 'A.A']);
    const px = body(await call(f, 'pixel_read', { points: [{ x: 4, y: 5 }] }));
    expect(px).toEqual({ ok: true, target: 'live', source: 'cel', pixels: [{ x: 4, y: 5, color: '#080808' }] });
    const img = await call(f, 'view_image', { maxSize: 64 });
    expect(img.structuredContent).toEqual({ ok: true, target: 'live', width: 64, height: 64, scale: 2, frames: [0] });
    expect(f.headlessCreated()).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────
// 대상 변경 알림(B42): acquire 뒤의 실패에도 targetSwitched가 실린다
// ─────────────────────────────────────────────────────────────

describe('대상 변경 알림(B42)', () => {
  const FIRST_CALLS: Array<[McpToolName, Record<string, unknown>, string]> = [
    ['read_pixel_map', { x: 400, y: 0 }, '읽을 영역 왼쪽 위 (400, 0)이 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)'],
    ['pixel_read', { points: [{ x: 400, y: 0 }] }, 'points[0] (400, 0)이 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)'],
    ['view_image', { frame: 99 }, '프레임 99가 없다. 프레임은 0~0이다(모두 1개)'],
  ];

  for (const [tool, args, message] of FIRST_CALLS) {
    it(`가짜 브리지로 실시간 → 헤드리스로 바뀐 첫 호출이 ${tool} ${JSON.stringify(args)}이면 isError이고 structuredContent.targetSwitched가 문자열이다`, async () => {
      const sw = toggleBridge(liveEngineTarget(), true);
      const f = await setup(sw.bridge);
      const first = body(await call(f, 'cel_inspect', {}));
      expect(first.target).toBe('live');
      expect('targetSwitched' in first).toBe(false);

      sw.detach();
      const failed = await call(f, tool, args);
      const parts = switchedFailure(failed);
      expect(parts.switched.startsWith(TO_HEADLESS)).toBe(true);
      expect(parts.message).toBe(message);

      // 알림은 바뀐 첫 호출에 한 번만 온다. 다음 호출은 헤드리스에서 알림 없이 성공한다
      const next = body(await call(f, 'pixel_read', { points: [{ x: 0, y: 0 }] }));
      expect(next).toEqual({ ok: true, target: 'headless', source: 'cel', pixels: [{ x: 0, y: 0, color: '#00000000' }] });
      expect(f.headlessCreated()).toBe(1);
    });
  }

  it('acquire 뒤의 다른 입력 검사 실패(없는 레이어·프레임, 몇 번째 점)도 대상이 바뀐 첫 호출이면 targetSwitched가 실린다', async () => {
    const sw = toggleBridge(liveEngineTarget(), true);
    const f = await setup(sw.bridge);
    const LAYER_3 = "레이어 3이 없다. 있는 레이어(0이 맨 아래): 0 '";
    const cases: Array<[McpToolName, Record<string, unknown>, string]> = [
      ['read_pixel_map', { layer: 3 }, LAYER_3],
      ['read_pixel_map', { frame: 99 }, '프레임 99가 없다. 프레임은 0~0이다(모두 1개)'],
      ['pixel_read', { points: [{ x: 0, y: 0 }, { x: 0, y: 32 }] }, 'points[1] (0, 32)가 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)'],
      ['pixel_read', { points: [{ x: 0, y: 0 }], layer: 3 }, LAYER_3],
      ['pixel_read', { points: [{ x: 0, y: 0 }], frame: 99 }, '프레임 99가 없다. 프레임은 0~0이다(모두 1개)'],
      ['cel_inspect', { layer: 3 }, LAYER_3],
      ['cel_inspect', { frame: 99 }, '프레임 99가 없다. 프레임은 0~0이다(모두 1개)'],
      ['view_image', { layer: 3 }, LAYER_3],
    ];
    for (const [tool, args, expected] of cases) {
      const label = `${tool} ${JSON.stringify(args)}`;
      sw.attach();
      expect(body(await call(f, 'cel_inspect', {})).target, label).toBe('live');
      sw.detach();
      const { switched, message } = switchedFailure(await call(f, tool, args));
      expect(switched.startsWith(TO_HEADLESS), label).toBe(true);
      expect(message.startsWith(expected), `${label}: ${message}`).toBe(true);
    }
  });

  it('헤드리스 → 실시간으로 바뀐 첫 호출에서 탭이 응답하지 않거나(거부된 Promise) 검사 뒤 화소를 읽지 못하면 그 문구와 targetSwitched가 함께 온다', async () => {
    const TAB_TIMEOUT = '탭이 응답하지 않았다(10초). npm run dev로 연 에디터 탭을 새로 고치거나 다시 연다';
    const reject = (): Promise<never> => Promise.reject(new Error(TAB_TIMEOUT));
    const base = liveEngineTarget();
    // summary는 되지만 읽는 훅은 응답하지 않는 탭. getCompositePixel은 그 사이 문서가 바뀐 경우처럼 null을 준다
    const broken: EditorTarget = {
      ...base,
      readPixelMap: reject,
      getPixel: reject,
      getCompositePixel: () => Promise.resolve(null),
      celHash: reject,
      colorCounts: reject,
      previewImage: reject,
    };
    const sw = toggleBridge(broken, false);
    const f = await setup(sw.bridge);
    expect(f.target.kind).toBe('headless');
    const cases: Array<[McpToolName, Record<string, unknown>, string]> = [
      ['read_pixel_map', {}, TAB_TIMEOUT],
      ['pixel_read', { points: [{ x: 1, y: 2 }] }, TAB_TIMEOUT],
      [
        'pixel_read',
        { points: [{ x: 1, y: 2 }], source: 'composite' },
        'points[0] (1, 2)의 화소를 읽지 못했다. editor_status로 문서 크기와 레이어·프레임을 다시 확인한다',
      ],
      ['cel_inspect', {}, TAB_TIMEOUT],
      ['cel_inspect', { scope: 'document' }, TAB_TIMEOUT],
      ['view_image', {}, TAB_TIMEOUT],
    ];
    for (const [tool, args, expected] of cases) {
      const label = `${tool} ${JSON.stringify(args)}`;
      sw.detach();
      expect(body(await call(f, 'read_pixel_map', { width: 1, height: 1 })).target, label).toBe('headless');
      sw.attach();
      const { switched, message } = switchedFailure(await call(f, tool, args));
      expect(switched.startsWith(TO_LIVE), label).toBe(true);
      expect(message, label).toBe(expected);
    }
  });

  it("실시간 → 헤드리스로 바뀐 첫 호출에서 훅이 던진 Error(512×512 6프레임 view_image {frame: 'all'}의 크기 상한)도 targetSwitched와 함께 온다", async () => {
    const headless = headlessTargetApi.create();
    await newDoc(headless, 512, 512);
    await addFrames(headless, 5);
    const sw = toggleBridge(liveEngineTarget(), true);
    const f = await setup(sw.bridge, headless);
    expect(body(await call(f, 'cel_inspect', {})).target).toBe('live');
    sw.detach();
    const { switched, message } = switchedFailure(await call(f, 'view_image', { frame: 'all' }));
    expect(switched.startsWith(TO_HEADLESS)).toBe(true);
    expect(message).toContain('2048');
    expect(message).toContain('frame에 프레임 번호');
  });

  it('acquire 전 입력 검사 실패(composite+layer, document+layer·frame, 알 수 없는 background)는 kit.fail(문구) 그대로이고, 대상 변경 알림은 대상을 쓰는 다음 호출에 실린다', async () => {
    const sw = toggleBridge(liveEngineTarget(), true);
    const f = await setup(sw.bridge);
    expect(body(await call(f, 'cel_inspect', {})).target).toBe('live');
    sw.detach();
    const COMPOSITE = "source 'composite'는 layer를 받지 않는다(보이는 레이어를 모두 합성한다). 한 레이어만 읽으려면 source를 생략한다";
    const early: Array<[McpToolName, Record<string, unknown>, string]> = [
      ['read_pixel_map', { layer: 0, source: 'composite' }, COMPOSITE],
      ['pixel_read', { points: [{ x: 0, y: 0 }], layer: 0, source: 'composite' }, COMPOSITE],
      [
        'cel_inspect',
        { scope: 'document', frame: 0 },
        "scope 'document'는 layer·frame을 받지 않는다(모든 셀의 색 합계와 활성 프레임 합성 알파를 돌려준다). 셀 하나를 보려면 scope를 생략한다",
      ],
      [
        'view_image',
        { background: 'red' },
        "background 'red'를 알 수 없다. 'checker'(체커보드), 'transparent'(알파 그대로) 또는 '#rrggbb'·'#rrggbbaa' 색(예: 배경 청록 '#081818')을 쓴다",
      ],
    ];
    for (const [tool, args, message] of early) {
      const r = await call(f, tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.content, tool).toEqual([{ type: 'text', text: message }]);
      expect(r.structuredContent, tool).toEqual({ ok: false, error: message });
    }
    // 위 실패들은 대상을 고르지 않았으므로 헤드리스는 아직 만들지 않았고, 알림은 다음 호출이 받는다
    expect(f.headlessCreated()).toBe(0);
    const next = body(await call(f, 'cel_inspect', {}));
    expect(next.target).toBe('headless');
    expect(typeof next.targetSwitched).toBe('string');
    expect(String(next.targetSwitched).startsWith(TO_HEADLESS)).toBe(true);
  });

  it('대상이 그대로이면 acquire 뒤 실패도 지금과 같은 문구만 온다(targetSwitched 없음)', async () => {
    const f = await setup();
    const r = await call(f, 'view_image', { frame: 99 });
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: '프레임 99가 없다. 프레임은 0~0이다(모두 1개)' }]);
    expect(r.structuredContent).toEqual({ ok: false, error: '프레임 99가 없다. 프레임은 0~0이다(모두 1개)' });
  });
});
