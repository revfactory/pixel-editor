// mcp-server 수용 기준 검사(헤드리스·stdio). 서버는 mcpServerFactory.create로 만들고 InMemoryTransport로 Client를 잇는다.
// stdio 검사는 .mcp.json과 같은 명령(node --import tsx src/mcp/server.ts)을 자식 프로세스로 띄운다.
// 기대 화소·크기·파일 이름은 계산하지 않고 결과를 직접 적는다.
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트가 끝나면 지운다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server as NetServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../core/types';
import { base64Api } from '../io/base64';
import { pngApi } from '../io/png';
import { mcpServerFactory, registrationMismatch } from './create-server';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { rootFromEnv, targetModeFromEnv } from './runtime';
import {
  MCP_ACTION_COVERAGE,
  MCP_HOOK_COVERAGE,
  MCP_ROOT_ENV,
  MCP_SERVER_INSTRUCTIONS,
  MCP_TARGET_ENV,
  MCP_TOOL_INFO,
  MCP_TOOL_NAMES,
} from './types';
import type { McpToolName } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const MCP_DIR = path.join(PROJECT_ROOT, 'src', 'mcp');
const STDIO_TIMEOUT_MS = 20000;
const T = '#00000000';

interface Called {
  readonly isError: boolean;
  /** content의 텍스트를 모두 이은 것 */
  readonly text: string;
  readonly body: Record<string, unknown>;
  readonly content: readonly unknown[];
}

interface Session {
  readonly client: Client;
  /** 파일 도구의 기준 폴더(mkdtemp 폴더 아래 root) */
  readonly root: string;
  /** 기준 폴더의 부모. 폴더 밖 쓰기가 없었는지 볼 때 쓴다 */
  readonly base: string;
}

const tempDirs: string[] = [];
const cleanups: (() => Promise<void>)[] = [];

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 중첩 객체에서 키 경로의 값. 중간이 객체가 아니면 undefined */
function at(v: unknown, ...keys: (string | number)[]): unknown {
  let cur: unknown = v;
  for (const k of keys) {
    if (typeof k === 'number') {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[k];
    } else {
      if (!isRecord(cur)) return undefined;
      cur = cur[k];
    }
  }
  return cur;
}

function makeTempRoot(prefix: string): { base: string; root: string } {
  const base = mkdtempSync(path.join(TMP_BASE, prefix));
  tempDirs.push(base);
  const root = path.join(base, 'root');
  mkdirSync(root);
  return { base, root };
}

/** 헤드리스 라우터(브리지 없음)와 임시 기준 폴더로 서버를 만들어 InMemoryTransport Client를 잇는다 */
async function openSession(): Promise<Session> {
  const { base, root } = makeTempRoot('mcp-server-');
  const router = targetRouterApi.create({ bridge: null, createHeadless: () => headlessTargetApi.create() });
  const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(root) });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'mcp-server-test', version: '1' });
  await client.connect(clientSide);
  cleanups.push(() => client.close());
  return { client, root, base };
}

async function call(client: Client, name: McpToolName, args: Record<string, unknown> = {}): Promise<Called> {
  const r = await client.callTool({ name, arguments: args });
  const content: readonly unknown[] = Array.isArray(r.content) ? r.content : [];
  const texts: string[] = [];
  for (const c of content) {
    if (isRecord(c) && typeof c.text === 'string') texts.push(c.text);
  }
  const sc: unknown = r.structuredContent;
  return { isError: r.isError === true, text: texts.join('\n'), body: isRecord(sc) ? sc : {}, content };
}

/** 성공해야 하는 호출. 실패면 문구를 함께 보여 준다 */
async function ok(client: Client, name: McpToolName, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const r = await call(client, name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
  expect(r.body.ok).toBe(true);
  return r.body;
}

async function pixel(client: Client, x: number, y: number, frame?: number): Promise<unknown> {
  const body = await ok(client, 'pixel_read', { points: [{ x, y }], ...(frame === undefined ? {} : { frame }) });
  return at(body, 'pixels', 0, 'color');
}

async function celHash(client: Client): Promise<unknown> {
  const body = await ok(client, 'cel_inspect', {});
  expect(typeof body.hash).toBe('string');
  return body.hash;
}

/** PixelBuffer의 (x, y) 화소를 '#rrggbbaa'로 */
function rgbaAt(buf: PixelBuffer, x: number, y: number): string {
  const i = (y * buf.width + x) * 4;
  const hex = (n: number | undefined): string => (n ?? 0).toString(16).padStart(2, '0');
  return `#${hex(buf.data[i])}${hex(buf.data[i + 1])}${hex(buf.data[i + 2])}${hex(buf.data[i + 3])}`;
}

function listTree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const r = rel === '' ? ent.name : `${rel}/${ent.name}`;
      out.push(ent.isDirectory() ? `${r}/` : r);
      if (ent.isDirectory()) walk(path.join(d, ent.name), r);
    }
  };
  walk(dir, '');
  return out.sort();
}

// ── 포트·자식 프로세스 도우미 ──

function listenOn(port: number): Promise<NetServer> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve(srv);
    });
  });
}

function closeNet(srv: NetServer): Promise<void> {
  return new Promise((resolve) => srv.close(() => resolve()));
}

/** 포트 0으로 연 뒤 닫아 지금 비어 있는 포트 번호를 얻는다 */
async function freePort(): Promise<number> {
  const srv = await listenOn(0);
  const addr = srv.address();
  const port = isRecord(addr) && typeof addr.port === 'number' ? addr.port : 0;
  await closeNet(srv);
  expect(port).toBeGreaterThan(0);
  return port;
}

function childEnv(port: number, root: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.TSX_DISABLE_CACHE = '1';
  env.PXE_MCP_PORT = String(port);
  env[MCP_ROOT_ENV] = root;
  return env;
}

interface StdioSession {
  readonly client: Client;
  readonly connectMs: number;
  stderr(): string;
}

/** .mcp.json과 같은 명령을 StdioClientTransport로 띄워 연결한다 */
async function openStdio(port: number, root: string): Promise<StdioSession> {
  const transport = new StdioClientTransport({
    command: 'node',
    args: ['--import', 'tsx', 'src/mcp/server.ts'],
    cwd: PROJECT_ROOT,
    env: childEnv(port, root),
    stderr: 'pipe',
  });
  let errText = '';
  transport.stderr?.on('data', (chunk: Buffer | string) => {
    errText += chunk.toString();
  });
  const client = new Client({ name: 'mcp-server-stdio-test', version: '1' });
  const t0 = Date.now();
  await client.connect(transport);
  const connectMs = Date.now() - t0;
  cleanups.push(() => client.close());
  return { client, connectMs, stderr: () => errText };
}

async function waitUntil(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${timeoutMs}ms 안에 ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

// ─────────────────────────────────────────────────────────────

describe('서버 조립: 도구 목록과 안내문', () => {
  it('listTools 이름 집합이 MCP_TOOL_NAMES(31개)와 같고, MCP_ACTION_COVERAGE·MCP_HOOK_COVERAGE의 모든 tool 값이 그 집합에 있다', async () => {
    const { client } = await openSession();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toHaveLength(31);
    expect(new Set(names).size).toBe(31);
    expect([...names].sort()).toEqual([...MCP_TOOL_NAMES].sort());
    const listed = new Set(names);
    const tableTools = [...Object.values(MCP_ACTION_COVERAGE), ...Object.values(MCP_HOOK_COVERAGE)].flatMap((c) =>
      'tool' in c ? [c.tool] : [],
    );
    // 표가 가리키는 도구는 editor_target을 뺀 30개 전부다(13-4절)
    expect(new Set(tableTools).size).toBe(30);
    for (const t of tableTools) expect(listed.has(t), t).toBe(true);
  });

  it('create가 등록 이름이 다르면 Error를 던지는 경로: registrationMismatch가 빠짐·중복·목록 밖 이름을 찾는다', () => {
    expect(registrationMismatch([...MCP_TOOL_NAMES])).toBeNull();
    // 순서가 달라도 같은 집합이면 통과
    expect(registrationMismatch([...MCP_TOOL_NAMES].reverse())).toBeNull();

    const missing = registrationMismatch(MCP_TOOL_NAMES.filter((n) => n !== 'view_image'));
    expect(missing).toContain('빠진 도구 view_image');
    expect(missing).toContain('MCP_TOOL_NAMES 31개');

    const dup = registrationMismatch([...MCP_TOOL_NAMES, 'doc_new']);
    expect(dup).toContain('두 번 등록한 도구 doc_new');

    const extra = registrationMismatch([...MCP_TOOL_NAMES, 'run_action']);
    expect(extra).toContain('MCP_TOOL_NAMES에 없는 도구 run_action');

    expect(registrationMismatch([])).toContain('빠진 도구 editor_status');
  });

  it("getInstructions()가 MCP_SERVER_INSTRUCTIONS와 같고 길이 2,000 이하이며 '(0,0)', '#rrggbb', '0이 맨 아래', 'headless', 'live'를 포함한다. getServerVersion()의 name이 'pixel-editor'다", async () => {
    const { client } = await openSession();
    const text = client.getInstructions();
    expect(text).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(text?.length ?? 0).toBeGreaterThan(0);
    expect(text?.length ?? Infinity).toBeLessThanOrEqual(2000);
    for (const word of ['(0,0)', '#rrggbb', '0이 맨 아래', 'headless', 'live']) expect(text).toContain(word);
    expect(client.getServerVersion()?.name).toBe('pixel-editor');
    expect(client.getServerVersion()?.version).toBe('0.1.0');
  });

  it("Math.round(JSON.stringify(tools, null, 2).length / 3.5)가 12,000 이하이고 모든 도구의 description이 100자 이상, 모든 properties에 description이 있으며 inputSchema.type이 'object'다. title·annotations는 MCP_TOOL_INFO대로다", async () => {
    const { client } = await openSession();
    const { tools } = await client.listTools();
    expect(Math.round(JSON.stringify(tools, null, 2).length / 3.5)).toBeLessThanOrEqual(12000);
    for (const tool of tools) {
      expect((tool.description ?? '').length, tool.name).toBeGreaterThanOrEqual(100);
      expect(tool.inputSchema.type, tool.name).toBe('object');
      // 최상위 유니언 금지(pixel-mcp 3-2절)
      expect(at(tool.inputSchema, 'anyOf'), tool.name).toBeUndefined();
      expect(at(tool.inputSchema, 'oneOf'), tool.name).toBeUndefined();
      for (const [key, prop] of Object.entries(tool.inputSchema.properties ?? {})) {
        const desc = at(prop, 'description');
        expect(typeof desc === 'string' && desc.length > 0, `${tool.name}.${key}`).toBe(true);
      }
      const name = MCP_TOOL_NAMES.find((n) => n === tool.name);
      expect(name, tool.name).toBeDefined();
      if (name === undefined) continue;
      const info = MCP_TOOL_INFO[name];
      expect(tool.title, name).toBe(info.title);
      if (info.readOnly) expect(tool.annotations, name).toEqual({ readOnlyHint: true });
      else expect(tool.annotations, name).toEqual({ destructiveHint: info.destructive });
    }
  });
});

describe('헤드리스 시나리오', () => {
  // 2등신 캐릭터 실루엣 24×25. (4, 3)에 놓아 바깥쪽 외곽선 두 겹(2화소)이 32×32 안에 들어가게 한다
  const HERO = [
    '........HHHHHHHH........',
    '......HHHHHHHHHHHH......',
    '.....HHHHHHHHHHHHHH.....',
    '....HHHHHHHHHHHHHHHH....',
    '....HHSSSSSSSSSSSSHH....',
    '....HSSSSSSSSSSSSSSH....',
    '....SSSHWSSSSSSHWSSS....',
    '....SSSHWSSSSSSHWSSS....',
    '....SSSSSSSSSSSSSSSS....',
    '.....SSSSSSYYSSSSSS.....',
    '......SSSSSSSSSSSS......',
    '........SSSSSSSS........',
    '.......BBBBBBBBBB.......',
    '.....BBBBBBBBBBBBBB.....',
    '....SBBBBBBBBBBBBBBS....',
    '....SSBBBBBBBBBBBBSS....',
    '.....S.BBBBBBBBBB.S.....',
    '.......BBBBBBBBBB.......',
    '.......YYYYYYYYYY.......',
    '.......BBBB..BBBB.......',
    '.......BBB....BBB.......',
    '......BBB......BBB......',
    '......BBB......BBB......',
    '.....HHHH......HHHH.....',
    '.....HHHH.......HHHH....',
  ];
  const HERO_LEGEND = { '.': null, H: '#181828', S: '#f8e8c8', W: '#f8f8f8', B: '#c8c8d8', Y: '#f8d808' };

  it("헤드리스 축소 시나리오가 MCP 도구만으로 성공한다: doc_new → palette_edit set → draw_pixel_map 실루엣 → effect_outline 두 번 → frame_edit duplicate 다섯 번 → set_duration → 프레임 3 다리 고치기 → effect_replace_color all → view_image all → export_sheet. PNG는 192×32, JSON meta.image 'hero-sheet.png', frames 6, 문서 색에 '#c808f8'이 있고 '#08f8f8'이 없다", async () => {
    const { client, root } = await openSession();

    const created = await ok(client, 'doc_new', { width: 32, height: 32, name: 'hero' });
    expect(created).toMatchObject({ target: 'headless', width: 32, height: 32, name: 'hero' });

    const palette = ['#080808', '#08f8f8', '#c808f8', '#f8f8f8', '#c8c8d8', '#181828', '#f8e8c8', '#f8d808'];
    const pal = await ok(client, 'palette_edit', { op: 'set', colors: palette });
    expect(pal.palette).toEqual(palette);

    const drawn = await ok(client, 'draw_pixel_map', { rows: HERO, legend: HERO_LEGEND, x: 4, y: 3 });
    expect(drawn.pixelsChanged).toBeGreaterThan(0);
    const silhouette = await ok(client, 'cel_inspect', {});
    expect(Object.keys(isRecord(silhouette.colors) ? silhouette.colors : {}).length).toBeGreaterThanOrEqual(2);

    await ok(client, 'effect_outline', { placement: 'outside', color: '#080808' });
    await ok(client, 'effect_outline', { color: '#08f8f8' });
    // 왼쪽 가장자리 y=9: 피부 (8,9) → 안쪽 검정 (7,9) → 바깥 시안 (6,9) → 투명 (5,9)
    expect(await pixel(client, 8, 9)).toBe('#f8e8c8');
    expect(await pixel(client, 7, 9)).toBe('#080808');
    expect(await pixel(client, 6, 9)).toBe('#08f8f8');
    expect(await pixel(client, 5, 9)).toBe(T);
    // 위쪽 x=12: 머리 (12,3) → (12,2) 검정 → (12,1) 시안 → (12,0) 투명
    expect(await pixel(client, 12, 3)).toBe('#181828');
    expect(await pixel(client, 12, 2)).toBe('#080808');
    expect(await pixel(client, 12, 1)).toBe('#08f8f8');
    expect(await pixel(client, 12, 0)).toBe(T);

    for (let i = 0; i < 5; i++) await ok(client, 'frame_edit', { op: 'duplicate' });
    const timed = await ok(client, 'frame_edit', { op: 'set_duration', frame: 0, ms: 100 });
    expect(Array.isArray(timed.frames) ? timed.frames.length : 0).toBe(6);
    expect(at(timed, 'frames', 0, 'duration')).toBe(100);

    // 프레임 3: 왼쪽 다리 (10..12, 24)를 지우고 (13..15, 24)로 옮긴다
    await ok(client, 'draw_pixel_map', { rows: ['TTTBBB'], legend: { T, B: '#c8c8d8' }, x: 10, y: 24, frame: 3 });
    expect(await pixel(client, 10, 24, 2)).toBe('#c8c8d8');
    expect(await pixel(client, 10, 24, 3)).toBe(T);
    expect(await pixel(client, 13, 24, 2)).toBe('#080808');
    expect(await pixel(client, 13, 24, 3)).toBe('#c8c8d8');

    const replaced = await ok(client, 'effect_replace_color', { from: '#08f8f8', to: '#c808f8', scope: 'all' });
    expect(replaced.changed).toBe(true);
    expect(await pixel(client, 6, 9, 0)).toBe('#c808f8');
    expect(await pixel(client, 12, 1, 5)).toBe('#c808f8');

    const view = await call(client, 'view_image', { frame: 'all' });
    expect(view.isError, view.text).toBe(false);
    expect(view.body.frames).toEqual([0, 1, 2, 3, 4, 5]);
    const image = view.content.find((c) => isRecord(c) && c.type === 'image');
    expect(at(image, 'mimeType')).toBe('image/png');
    const imgData = at(image, 'data');
    expect(typeof imgData).toBe('string');
    const previewPng = pngApi.decode(base64Api.decode(typeof imgData === 'string' ? imgData : ''));
    expect(previewPng.width).toBe(view.body.width);
    expect(previewPng.height).toBe(view.body.height);
    // 6프레임을 가로로 이었으므로 가로가 세로보다 길다
    expect(previewPng.width).toBeGreaterThan(previewPng.height * 5);

    const sheet = await ok(client, 'export_sheet', { path: 'out/hero-sheet.png' });
    expect(at(sheet, 'png', 'path')).toBe(path.join(root, 'out', 'hero-sheet.png'));
    expect(at(sheet, 'json', 'path')).toBe(path.join(root, 'out', 'hero-sheet.json'));
    const png = pngApi.decode(new Uint8Array(readFileSync(path.join(root, 'out', 'hero-sheet.png'))));
    expect(png.width).toBe(192);
    expect(png.height).toBe(32);
    // 시트 화소: 프레임 k의 (x, y)는 (32k + x, y)
    expect(rgbaAt(png, 6, 9)).toBe('#c808f8ff');
    expect(rgbaAt(png, 160 + 6, 9)).toBe('#c808f8ff');
    expect(rgbaAt(png, 64 + 10, 24)).toBe('#c8c8d8ff');
    expect(rgbaAt(png, 96 + 10, 24)).toBe('#00000000');
    const json: unknown = JSON.parse(readFileSync(path.join(root, 'out', 'hero-sheet.json'), 'utf8'));
    expect(at(json, 'meta', 'image')).toBe('hero-sheet.png');
    expect(at(json, 'meta', 'size')).toEqual({ w: 192, h: 32 });
    const frames = at(json, 'frames');
    expect(Array.isArray(frames) ? frames.length : 0).toBe(6);
    expect(at(json, 'frames', 0, 'duration')).toBe(100);
    expect(at(json, 'frames', 5, 'frame')).toEqual({ x: 160, y: 0, w: 32, h: 32 });

    const doc = await ok(client, 'cel_inspect', { scope: 'document' });
    const colors = isRecord(doc.colors) ? doc.colors : {};
    expect(colors['#c808f8']).toBeGreaterThan(0);
    expect(colors['#08f8f8']).toBeUndefined();
  });

  it("E5: draw_pixel_map, draw_stroke(pen), draw_stroke(fill), effect_outline, effect_replace_color, selection_edit {op: 'delete'} 각각 뒤 edit_undo {} 한 번이면 cel_inspect hash가 호출 전과 같다", async () => {
    const { client } = await openSession();
    await ok(client, 'doc_new', { width: 8, height: 8, name: 'e5' });

    /** 바꾸는 호출 → 해시가 바뀌었는지 → edit_undo {} 한 번 → 해시가 호출 전과 같은지. 끝나면 다시 실행해 다음 단계 재료로 남긴다 */
    const undoable = async (name: McpToolName, args: Record<string, unknown>): Promise<void> => {
      const before = await celHash(client);
      await ok(client, name, args);
      const after = await celHash(client);
      expect(after, `${name}가 셀을 바꾸지 않았다`).not.toBe(before);
      const undo = await ok(client, 'edit_undo', {});
      expect(undo.undone).toBe(1);
      expect(await celHash(client), `${name} 뒤 실행 취소`).toBe(before);
      await ok(client, 'edit_redo', {});
      expect(await celHash(client)).toBe(after);
    };

    await undoable('draw_pixel_map', { rows: ['KK', 'KK'], legend: { K: '#c8c8d8' }, x: 3, y: 3 });
    await undoable('draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }, { x: 2, y: 0 }], color: '#f8f8f8' });
    await undoable('draw_stroke', { tool: 'fill', points: [{ x: 7, y: 7 }], color: '#181828' });
    // 채우기가 바탕을 모두 칠했으므로 외곽선 재료를 위해 되돌려 둔다
    await ok(client, 'edit_undo', {});
    await undoable('effect_outline', { placement: 'outside', color: '#080808' });
    await undoable('effect_replace_color', { from: '#c8c8d8', to: '#c808f8' });
    await ok(client, 'selection_edit', { op: 'set', x: 3, y: 3, width: 2, height: 2 });
    await undoable('selection_edit', { op: 'delete' });
  });

  it("E7: draw_pixel_map {x: 31}(범위 밖), draw_stroke {points: [{x: 99, y: 0}]}, color_set {primary: 'red'}, export_png {path: '../x.png'} 같은 오류 호출 뒤에도 같은 세션의 editor_status가 ok다", async () => {
    const { client, base } = await openSession();
    await ok(client, 'doc_new', { width: 32, height: 32, name: 'e7' });
    const filesBefore = listTree(base);

    const bad: [McpToolName, Record<string, unknown>, string][] = [
      ['draw_pixel_map', { rows: ['KK'], legend: { K: '#080808' }, x: 31, y: 0 }, '0~30'],
      ['draw_stroke', { tool: 'pen', points: [{ x: 99, y: 0 }] }, '0~31'],
      ['color_set', { primary: 'red' }, '#rrggbb'],
      ['export_png', { path: '../x.png' }, '../x.png'],
    ];
    for (const [name, args, hint] of bad) {
      const r = await call(client, name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(true);
      expect(r.text, name).toContain(hint);
    }
    // 폴더 밖 경로 거부 뒤 기준 폴더와 그 부모에 새 파일이 없다
    expect(listTree(base)).toEqual(filesBefore);

    const status = await ok(client, 'editor_status', {});
    expect(at(status, 'summary', 'width')).toBe(32);
    expect(at(status, 'summary', 'name')).toBe('e7');
    // 실패한 호출은 문서를 바꾸지 않았다(새 문서 직후 그대로)
    expect(at(status, 'summary', 'undoDepth')).toBe(0);
  });
});

describe('실행 환경 값', () => {
  it('PXE_MCP_ROOT가 없거나 빈 문자열이면 프로젝트 루트, 있으면 그 경로다. PXE_MCP_TARGET이 auto·headless·live가 아니면 auto다', () => {
    expect(rootFromEnv({})).toBe(path.resolve(PROJECT_ROOT));
    expect(rootFromEnv({ [MCP_ROOT_ENV]: '' })).toBe(path.resolve(PROJECT_ROOT));
    expect(rootFromEnv({ [MCP_ROOT_ENV]: TMP_BASE })).toBe(TMP_BASE);
    expect(targetModeFromEnv({})).toBe('auto');
    expect(targetModeFromEnv({ [MCP_TARGET_ENV]: 'headless' })).toBe('headless');
    expect(targetModeFromEnv({ [MCP_TARGET_ENV]: 'live' })).toBe('live');
    expect(targetModeFromEnv({ [MCP_TARGET_ENV]: 'auto' })).toBe('auto');
    expect(targetModeFromEnv({ [MCP_TARGET_ENV]: 'LIVE' })).toBe('auto');
  });
});

describe('stdio 진입점', () => {
  it(
    'stdio: .mcp.json과 같은 명령을 StdioClientTransport로 띄우면 5,000ms 안에 연결되고 listTools가 31개, callTool editor_status가 isError가 아니며 structuredContent.status.live.listening이 true다',
    async () => {
      const { root } = makeTempRoot('mcp-stdio-');
      const port = await freePort();
      const s = await openStdio(port, root);
      expect(s.connectMs).toBeLessThan(5000);
      const { tools } = await s.client.listTools();
      expect(tools).toHaveLength(31);
      const status = await call(s.client, 'editor_status', {});
      expect(status.isError, status.text).toBe(false);
      expect(at(status.body, 'status', 'live', 'listening')).toBe(true);
      expect(at(status.body, 'status', 'live', 'port')).toBe(port);
      expect(at(status.body, 'status', 'current')).toBe('headless');
      // 시작 로그는 stderr 한 줄(서버 이름, 기준 폴더, 브리지 포트)이고 예외 스택이 없다
      const log = s.stderr();
      expect(log).toContain('pixel-editor MCP 서버');
      expect(log).toContain(root);
      expect(log).toContain(`브리지 포트 ${port} listening`);
      expect(log).not.toMatch(/\n\s+at /);
    },
    STDIO_TIMEOUT_MS,
  );

  it(
    '다른 자식 프로세스에서 stdin만 닫으면 5초 안에 종료 코드 0으로 끝나고, 그 뒤 같은 포트로 net 서버를 열 수 있다(포트 해제)',
    async () => {
      const { root } = makeTempRoot('mcp-stdin-');
      const port = await freePort();
      const child = spawn('node', ['--import', 'tsx', 'src/mcp/server.ts'], {
        cwd: PROJECT_ROOT,
        env: childEnv(port, root),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let errText = '';
      let outText = '';
      child.stderr.on('data', (c: Buffer) => {
        errText += c.toString();
      });
      child.stdout.on('data', (c: Buffer) => {
        outText += c.toString();
      });
      let exitCode: number | null | undefined;
      const exited = new Promise<void>((resolve) => {
        child.once('exit', (code) => {
          exitCode = code;
          resolve();
        });
      });
      cleanups.push(async () => {
        if (exitCode === undefined) child.kill('SIGKILL');
      });
      await waitUntil(() => errText.includes(`브리지 포트 ${port} listening`), 10000, `서버 시작 로그를 받지 못했다: ${errText}`);

      const t0 = Date.now();
      child.stdin.end();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      expect(exitCode, `stdin을 닫은 뒤 5초 안에 끝나지 않았다. stderr: ${errText}`).toBe(0);
      expect(Date.now() - t0).toBeLessThan(5000);
      // 요청을 보내지 않았으므로 stdout에는 아무것도 없다(프로토콜 외 출력 없음)
      expect(outText).toBe('');
      expect(errText).toContain('stdin');

      const again = await listenOn(port);
      await closeNet(again);
    },
    STDIO_TIMEOUT_MS,
  );

  it(
    "포트 사용 중(L6): 먼저 net 서버로 포트 P를 잡아 두고 PXE_MCP_PORT=P로 띄운 서버도 연결되며, editor_status의 status.live.listening이 false이고 reason에 String(P)와 'PXE_MCP_PORT'가 있고, draw_pixel_map이 헤드리스에서 ok다",
    async () => {
      const { root } = makeTempRoot('mcp-busy-');
      const port = await freePort();
      const holder = await listenOn(port);
      cleanups.push(() => closeNet(holder));

      const s = await openStdio(port, root);
      expect(s.connectMs).toBeLessThan(5000);
      const status = await call(s.client, 'editor_status', {});
      expect(status.isError, status.text).toBe(false);
      expect(at(status.body, 'status', 'live', 'listening')).toBe(false);
      const reason = at(status.body, 'status', 'reason');
      expect(typeof reason).toBe('string');
      expect(reason).toContain(String(port));
      expect(reason).toContain('PXE_MCP_PORT');
      expect(at(status.body, 'status', 'current')).toBe('headless');

      const drawn = await call(s.client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
      expect(drawn.isError, drawn.text).toBe(false);
      expect(drawn.body).toMatchObject({ ok: true, target: 'headless', pixelsChanged: 1 });
    },
    STDIO_TIMEOUT_MS,
  );
});

describe('stdout 보호(파일 검색)', () => {
  it("src/mcp/server.ts에 'import ' 또는 'import type'으로 시작하는 줄이 없고, src/mcp 아래 어떤 파일에도 console.log·console.info·console.debug 호출이 없다(server.ts의 바꾸기 할당 줄 제외)", () => {
    const entry = readFileSync(path.join(MCP_DIR, 'server.ts'), 'utf8').split('\n');
    expect(entry.filter((line) => /^\s*import\s/.test(line))).toEqual([]);
    // 바꾸기 할당 세 줄이 맨 처음 실행되는 문장이고, 런타임은 동적 import로 그 뒤에 불러온다
    const code = entry.filter((line) => line.trim() !== '' && !line.trim().startsWith('//'));
    expect(code.slice(0, 3).map((l) => l.split('=')[0]?.trim())).toEqual(['console.log', 'console.info', 'console.debug']);
    expect(entry.join('\n')).toContain("import('./runtime')");

    const callPattern = new RegExp(['console', '\\.', '(log|info|debug)', '\\s*\\('].join(''));
    // 문자열 안의 글자(예: 검색식 자체를 시험하는 테스트의 문자열)는 호출이 아니므로 문자열·주석을 지운 뒤 찾는다
    const codeOnly = (line: string): string =>
      line
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\]|\\.)*`/g, '``')
        .replace(/\/\/.*$/, '');
    // 검색식 자체 확인: 실제 호출은 찾고 문자열 안 글자는 넘긴다(소스에 호출 글자가 생기지 않게 이어 붙인다)
    const realCall = ['  console', 'info(1);'].join('.');
    expect(callPattern.test(codeOnly(realCall))).toBe(true);
    expect(callPattern.test(codeOnly(`f('${realCall}')`))).toBe(false);
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.ts$/.test(ent.name)) {
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (callPattern.test(codeOnly(line))) offenders.push(`${path.relative(PROJECT_ROOT, p)}:${i + 1}: ${line.trim()}`);
            });
        }
      }
    };
    walk(MCP_DIR);
    expect(offenders).toEqual([]);
  });
});
