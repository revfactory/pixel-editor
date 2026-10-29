// tools-file 수용 기준 검사. 기준 폴더는 프로젝트 안 _workspace/tmp/ 아래 mkdtemp 폴더의 root 하위 폴더다.
// 부모 폴더(mkdtemp 폴더)도 이 테스트만 쓰므로, 폴더 밖 경로 거부 뒤 부모에 파일이 생겼는지 목록으로 비교할 수 있다.
// 기대값(PNG 크기, 화소 값, 파일 이름)은 계산하지 않고 결과를 직접 적는다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ActionResult, HexColor, PixelBuffer } from '../../../src/core/types';
import { PXE_HOOK_VERSION } from '../../../src/debug/types';
import { pngApi } from '../../../src/io/png';
import { mcpFilesApi } from '../../../src/mcp/files';
import { headlessTargetApi } from '../../../src/mcp/headless';
import { targetRouterApi } from '../../../src/mcp/router';
import { toolKit } from '../../../src/mcp/tool-kit';
import { fileTools } from './tools-file.noafter';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_GROUPS, MCP_TOOL_INFO, MCP_TOOL_JSON_BUDGET, MCP_TOOL_NAMES } from '../../../src/mcp/types';
import type { BridgeServer, EditorTarget, McpFiles, McpToolName, TargetRouter } from '../../../src/mcp/types';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const SOURCE = path.join(PROJECT_ROOT, 'src', 'mcp', 'tools-file.ts');

interface Ctx {
  /** mkdtemp 폴더. 기준 폴더의 부모다 */
  readonly base: string;
  readonly files: McpFiles;
  readonly router: TargetRouter;
  readonly client: Client;
  readonly target: EditorTarget;
  readonly registered: readonly McpToolName[];
}

interface CallOutcome {
  readonly isError: boolean;
  /** content의 text 항목을 이은 문자열 */
  readonly text: string;
  readonly body: Record<string, unknown>;
}

const createdBases: string[] = [];
let ctx: Ctx;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isToolName(n: string): n is McpToolName {
  return MCP_TOOL_NAMES.some((t) => t === n);
}

/** 가짜 브리지: target()이 실시간 대상처럼 보이는 엔진을 돌려준다(실제 소켓 없음) */
function liveBridge(live: EditorTarget): BridgeServer {
  return {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => [
      { id: 1, pageUrl: 'http://localhost:5180/', connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true },
    ],
    target: () => live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
}

async function setup(
  bridge: BridgeServer | null = null,
  createHeadless: () => EditorTarget = () => headlessTargetApi.create(),
): Promise<Ctx> {
  const base = mkdtempSync(path.join(TMP_BASE, 'tools-file-'));
  createdBases.push(base);
  const root = path.join(base, 'root');
  mkdirSync(root);
  const files = mcpFilesApi.create(root);
  const router = targetRouterApi.create({ bridge, createHeadless });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const registered = fileTools.register(server, { router, files, kit: toolKit });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-file-test', version: '1' });
  await client.connect(clientSide);
  // 준비 그림은 도구가 쓰는 것과 같은 대상의 훅 함수로 직접 만든다(다른 도구 묶음을 쓰지 않는다)
  const target = router.acquire('editor_status').target;
  return { base, files, router, client, target, registered };
}

async function call(name: McpToolName, args: Record<string, unknown>): Promise<CallOutcome> {
  const r = await ctx.client.callTool({ name, arguments: args });
  const content: unknown = r.content;
  const texts: string[] = [];
  if (Array.isArray(content)) {
    for (const c of content) {
      if (isRecord(c) && typeof c.text === 'string') texts.push(c.text);
    }
  }
  const sc: unknown = r.structuredContent;
  return { isError: r.isError === true, text: texts.join('\n'), body: isRecord(sc) ? sc : {} };
}

/** 폴더 아래 모든 파일·폴더의 상대 경로(정렬) */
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

/** 기준 폴더와 그 부모(mkdtemp 폴더) 전체 목록. 기준 폴더는 부모 아래 'root/'로 함께 들어간다 */
function snapshot(): string[] {
  return listTree(ctx.base);
}

/** isError여야 하는 호출. 호출 전후 기준 폴더·부모 폴더 목록이 같은지까지 확인하고 문구를 돌려준다 */
async function expectFailNoNewFiles(name: McpToolName, args: Record<string, unknown>): Promise<string> {
  const before = snapshot();
  const r = await call(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(true);
  // 처리 함수의 실패는 { ok: false, error }를 싣는다. SDK 입력 검사에서 막힌 호출은 structuredContent가 없다
  if (r.body.ok !== undefined) expect(r.body).toEqual({ ok: false, error: r.text });
  expect(snapshot()).toEqual(before);
  return r.text;
}

async function expectOk(name: McpToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await call(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
  expect(r.body.ok).toBe(true);
  return r.body;
}

function rootPath(...parts: string[]): string {
  return path.join(ctx.files.root, ...parts);
}

function decodePng(abs: string): PixelBuffer {
  return pngApi.decode(new Uint8Array(readFileSync(abs)));
}

function px(buf: PixelBuffer, x: number, y: number): number[] {
  const i = (y * buf.width + x) * 4;
  return Array.from(buf.data.slice(i, i + 4));
}

/** (x, y) 한 화소를 칠한다(활성 레이어·프레임, 실행 취소 한 단계) */
async function paint(x: number, y: number, color: HexColor): Promise<void> {
  const r = await ctx.target.drawPixelMap({ rows: ['K'], legend: { K: color }, x, y });
  expect(r.ok, r.message).toBe(true);
}

async function run(action: Parameters<EditorTarget['run']>[0]): Promise<void> {
  const r = await ctx.target.run(action);
  expect(r.ok, r.message).toBe(true);
}

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

beforeEach(async () => {
  ctx = await setup();
});

afterEach(async () => {
  await ctx.client.close();
  rmSync(ctx.base, { recursive: true, force: true });
});

afterAll(() => {
  for (const dir of createdBases) expect(existsSync(dir)).toBe(false);
});

describe('도구 등록', () => {
  it("listTools()의 도구 이름 집합이 MCP_TOOL_GROUPS['file']와 같고(6개), register가 돌려준 배열도 같다", async () => {
    const { tools } = await ctx.client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(['export_png', 'export_sheet', 'palette_load', 'palette_save', 'project_open', 'project_save']);
    expect(names).toEqual([...MCP_TOOL_GROUPS.file].sort());
    expect(ctx.registered).toEqual(['project_save', 'project_open', 'export_png', 'export_sheet', 'palette_save', 'palette_load']);
    expect(ctx.registered).toEqual(MCP_TOOL_GROUPS.file);
  });

  it("모든 도구의 inputSchema.type이 'object'이고 최상위에 anyOf·oneOf가 없으며 모든 properties에 description이 있다. 도구 description은 100자 이상이다. title이 MCP_TOOL_INFO의 title이고, annotations가 readOnly 도구는 readOnlyHint true, 나머지는 destructiveHint가 MCP_TOOL_INFO의 destructive 값이다", async () => {
    const { tools } = await ctx.client.listTools();
    expect(tools).toHaveLength(6);
    for (const tool of tools) {
      expect(isToolName(tool.name), tool.name).toBe(true);
      if (!isToolName(tool.name)) continue;
      const info = MCP_TOOL_INFO[tool.name];
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.inputSchema, tool.name).not.toHaveProperty('anyOf');
      expect(tool.inputSchema, tool.name).not.toHaveProperty('oneOf');
      const props = tool.inputSchema.properties ?? {};
      expect(Object.keys(props).length, tool.name).toBeGreaterThan(0);
      for (const [key, prop] of Object.entries(props)) {
        const desc: unknown = isRecord(prop) ? prop.description : undefined;
        expect(typeof desc, `${tool.name}.${key}`).toBe('string');
        expect(String(desc).length, `${tool.name}.${key}`).toBeGreaterThan(0);
      }
      expect((tool.description ?? '').length, tool.name).toBeGreaterThanOrEqual(100);
      expect(tool.title, tool.name).toBe(info.title);
      if (info.readOnly) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      else expect(tool.annotations?.destructiveHint, tool.name).toBe(info.destructive);
    }
    // 이 묶음에는 문서를 통째로 바꾸는 도구가 project_open 하나다
    const destructive = tools.filter((t) => t.annotations?.destructiveHint === true).map((t) => t.name);
    expect(destructive).toEqual(['project_open']);
  });

  it("JSON.stringify((await client.listTools()).tools, null, 2).length가 MCP_TOOL_JSON_BUDGET['file'] 이하다", async () => {
    const { tools } = await ctx.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    expect(MCP_TOOL_JSON_BUDGET.file).toBe(6800);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.file);
  });

  it('src/mcp/tools-file.ts에 다른 tools-*.ts import와 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const src = readFileSync(SOURCE, 'utf8');
    expect(src).toContain("export const fileTools: McpToolGroup = { id: 'file', register }");
    expect(src).not.toMatch(/from\s+['"][^'"]*tools-[a-z]+['"]/);
    expect(src).not.toMatch(/import\(\s*['"][^'"]*tools-[a-z]+['"]\s*\)/);
    expect(src).not.toMatch(/console\s*\.\s*(log|info|debug)\b/);
  });
});

describe('project_save', () => {
  it("한 화소를 칠해 dirty인 문서에서 project_save {path: 'out/hero.pxe.json'}은 ok이고 기준 폴더의 out/hero.pxe.json이 생기며 결과 path가 그 절대 경로, bytes가 파일 크기이고 summary.dirty가 false다. 같은 호출을 다시 하면 isError이고 문구에 'overwrite'가 있으며, overwrite: true면 ok다. {path: 'out/hero.json'}은 isError이고 문구에 '.pxe.json'이 있다", async () => {
    await paint(0, 0, '#080808');
    expect((await ctx.target.summary()).dirty).toBe(true);

    const body = await expectOk('project_save', { path: 'out/hero.pxe.json' });
    const abs = rootPath('out', 'hero.pxe.json');
    expect(existsSync(abs)).toBe(true);
    expect(body.path).toBe(abs);
    expect(body.bytes).toBe(statSync(abs).size);
    expect(body.dirty).toBe(false);
    expect(body.target).toBe('headless');
    expect((await ctx.target.summary()).dirty).toBe(false);
    // 저장한 텍스트가 프로젝트 파일 형식이다
    const saved: unknown = JSON.parse(readFileSync(abs, 'utf8'));
    expect(isRecord(saved) ? saved.format : null).toBe('pixel-editor-project');

    const sizeBefore = statSync(abs).size;
    await paint(1, 0, '#08f8f8');
    const again = await expectFailNoNewFiles('project_save', { path: 'out/hero.pxe.json' });
    expect(again).toContain('overwrite');
    expect(again).toContain(abs);
    // 덮어쓰기를 거부한 호출은 파일도, 저장 표시(dirty)도 바꾸지 않는다
    expect(statSync(abs).size).toBe(sizeBefore);
    expect((await ctx.target.summary()).dirty).toBe(true);

    const over = await expectOk('project_save', { path: 'out/hero.pxe.json', overwrite: true });
    expect(over.path).toBe(abs);
    expect(over.dirty).toBe(false);
    expect(statSync(abs).size).not.toBe(sizeBefore);

    const badExt = await expectFailNoNewFiles('project_save', { path: 'out/hero.json' });
    expect(badExt).toContain('.pxe.json');
    expect(existsSync(rootPath('out', 'hero.json'))).toBe(false);
  });

  it("project_save {path: '../x.pxe.json'}과 기준 폴더 밖 절대 경로는 isError이고 기준 폴더의 부모에 x.pxe.json이 생기지 않는다", async () => {
    await paint(0, 0, '#080808');
    const parentFile = path.join(ctx.base, 'x.pxe.json');

    const rel = await expectFailNoNewFiles('project_save', { path: '../x.pxe.json' });
    expect(rel).toContain('프로젝트 폴더 밖');
    expect(existsSync(parentFile)).toBe(false);

    const absOutside = await expectFailNoNewFiles('project_save', { path: parentFile });
    expect(absOutside).toContain('프로젝트 폴더 밖');
    expect(existsSync(parentFile)).toBe(false);

    // 거부된 저장은 저장 표시도 하지 않는다
    expect((await ctx.target.summary()).dirty).toBe(true);
  });
});

describe('project_open', () => {
  it("저장 뒤 화소를 더 칠해 dirty인 문서에서 project_open {path: 'out/hero.pxe.json'}은 isError이고 문구에 'discard'가 있으며 celHash가 그대로다. discard: true면 ok이고 celHash가 저장 때와 같다. 없는 파일은 isError이고 문구에 절대 경로가 있다. 내용이 '{' 하나인 파일은 isError이고 문서가 그대로다", async () => {
    await paint(0, 0, '#080808');
    await expectOk('project_save', { path: 'out/hero.pxe.json' });
    const savedHash = await ctx.target.celHash();

    await paint(5, 5, '#08f8f8');
    const dirtyHash = await ctx.target.celHash();
    expect(dirtyHash).not.toBe(savedHash);
    expect((await ctx.target.summary()).dirty).toBe(true);

    const refused = await expectFailNoNewFiles('project_open', { path: 'out/hero.pxe.json' });
    expect(refused).toContain('discard');
    expect(refused).toContain('project_save');
    expect(await ctx.target.celHash()).toBe(dirtyHash);
    expect(await ctx.target.getPixel(5, 5)).toBe('#08f8f8');

    const opened = await expectOk('project_open', { path: 'out/hero.pxe.json', discard: true });
    expect(await ctx.target.celHash()).toBe(savedHash);
    expect(await ctx.target.getPixel(0, 0)).toBe('#080808');
    expect(await ctx.target.getPixel(5, 5)).toBe('#00000000');
    expect(opened.name).toBe('sprite');
    expect(opened.width).toBe(32);
    expect(opened.height).toBe(32);
    expect(opened.layers).toEqual([{ index: 0, id: expect.any(String), name: expect.any(String), visible: true, opacity: 1 }]);
    expect(opened.frames).toEqual([{ index: 0, duration: 100 }]);
    expect(opened.changed).toBe(true);
    expect(opened.dirty).toBe(false);
    expect(opened.undoDepth).toBe(0);

    const missingAbs = rootPath('out', 'none.pxe.json');
    const missing = await expectFailNoNewFiles('project_open', { path: 'out/none.pxe.json' });
    expect(missing).toContain(missingAbs);

    writeFileSync(rootPath('out', 'broken.pxe.json'), '{');
    await paint(7, 7, '#c808f8');
    const hashBefore = await ctx.target.celHash();
    const revBefore = (await ctx.target.summary()).revision;
    const broken = await expectFailNoNewFiles('project_open', { path: 'out/broken.pxe.json', discard: true });
    expect(broken).toContain(rootPath('out', 'broken.pxe.json'));
    expect(await ctx.target.celHash()).toBe(hashBefore);
    const after = await ctx.target.summary();
    expect(after.revision).toBe(revBefore);
    expect(after.dirty).toBe(true);
    expect(await ctx.target.getPixel(7, 7)).toBe('#c808f8');
  });

  it('project_open은 레이어·프레임이 여러 개인 문서를 그대로 되살린다(project_save와 짝)', async () => {
    await paint(0, 0, '#080808');
    await run({ type: 'layer.add' });
    await paint(2, 1, '#08f8f8');
    await run({ type: 'frame.duplicate' });
    await run({ type: 'frame.setDuration', ms: 80 });
    await expectOk('project_save', { path: 'multi.pxe.json' });
    await run({ type: 'document.new', options: { width: 8, height: 8 } });

    const opened = await expectOk('project_open', { path: 'multi.pxe.json' });
    expect(opened.width).toBe(32);
    expect(opened.layers).toHaveLength(2);
    expect(opened.frames).toEqual([
      { index: 0, duration: 100 },
      { index: 1, duration: 80 },
    ]);
    expect(await ctx.target.getPixel(0, 0, { layer: 0, frame: 1 })).toBe('#080808');
    expect(await ctx.target.getPixel(2, 1, { layer: 1, frame: 1 })).toBe('#08f8f8');
    expect(await ctx.target.getPixel(2, 1, { layer: 0, frame: 0 })).toBe('#00000000');
  });
});

describe('export_png', () => {
  it("(0,0)이 '#080808'인 32×32에서 export_png {path: 'out/a.png', scale: 2}의 파일을 pngApi.decode하면 64×64이고 (0,0)·(1,1)이 #080808, (2,0)이 투명이다. 같은 경로에 다시 쓰면 isError이고 파일 바이트가 그대로다. 숨긴 레이어 1을 {layer: 1}로 내보내면 그 레이어 화소가 들어 있다. {path: '../a.png'}는 isError이고 파일이 생기지 않는다", async () => {
    await paint(0, 0, '#080808');
    const s = await ctx.target.summary();
    expect([s.width, s.height]).toEqual([32, 32]);

    const body = await expectOk('export_png', { path: 'out/a.png', scale: 2 });
    const abs = rootPath('out', 'a.png');
    expect(body.path).toBe(abs);
    expect(body.bytes).toBe(statSync(abs).size);
    expect(body.width).toBe(64);
    expect(body.height).toBe(64);
    expect(body.changed).toBe(false);
    const img = decodePng(abs);
    expect([img.width, img.height]).toEqual([64, 64]);
    expect(px(img, 0, 0)).toEqual([8, 8, 8, 255]);
    expect(px(img, 1, 1)).toEqual([8, 8, 8, 255]);
    expect(px(img, 2, 0)).toEqual([0, 0, 0, 0]);

    const bytesBefore = readFileSync(abs);
    await paint(0, 0, '#08f8f8');
    const again = await expectFailNoNewFiles('export_png', { path: 'out/a.png', scale: 2 });
    expect(again).toContain('overwrite');
    expect(readFileSync(abs).equals(bytesBefore)).toBe(true);

    // 숨긴 레이어 1: 합성 내보내기에는 빠지고, {layer: 1}로는 그 레이어 화소만 나온다
    await run({ type: 'layer.add' });
    await paint(5, 3, '#c808f8');
    await run({ type: 'layer.setProps', props: { visible: false } });
    const hidden = (await ctx.target.summary()).layers[1];
    expect(hidden?.visible).toBe(false);

    const layerBody = await expectOk('export_png', { path: 'out/layer1.png', layer: 1 });
    expect(layerBody.width).toBe(32);
    expect(layerBody.height).toBe(32);
    const layerImg = decodePng(rootPath('out', 'layer1.png'));
    expect([layerImg.width, layerImg.height]).toEqual([32, 32]);
    expect(px(layerImg, 5, 3)).toEqual([200, 8, 248, 255]);
    expect(px(layerImg, 0, 0)).toEqual([0, 0, 0, 0]);

    await expectOk('export_png', { path: 'out/composite.png' });
    const compImg = decodePng(rootPath('out', 'composite.png'));
    expect(px(compImg, 5, 3)).toEqual([0, 0, 0, 0]);
    expect(px(compImg, 0, 0)).toEqual([8, 248, 248, 255]);

    const outside = await expectFailNoNewFiles('export_png', { path: '../a.png' });
    expect(outside).toContain('프로젝트 폴더 밖');
    expect(existsSync(path.join(ctx.base, 'a.png'))).toBe(false);
  });

  it('export_png는 확장자·레이어·프레임 범위가 틀리면 isError이고 파일을 만들지 않는다. 1×1 문서도 배율대로 내보낸다', async () => {
    expect(await expectFailNoNewFiles('export_png', { path: 'out/a.jpg' })).toContain("'.png'");
    expect(await expectFailNoNewFiles('export_png', { path: 'out/a.png', layer: 3 })).toContain('레이어 3이 없다');
    expect(await expectFailNoNewFiles('export_png', { path: 'out/a.png', frame: 2 })).toContain('프레임 2가 없다');
    // 배율 상한 16을 넘으면 스키마가 막는다
    expect(await expectFailNoNewFiles('export_png', { path: 'out/a.png', scale: 17 })).toContain('scale');

    await run({ type: 'document.new', options: { width: 1, height: 1 } });
    await paint(0, 0, '#f8d808');
    const body = await expectOk('export_png', { path: 'one.png', scale: 16 });
    expect([body.width, body.height]).toEqual([16, 16]);
    const img = decodePng(rootPath('one.png'));
    expect([img.width, img.height]).toEqual([16, 16]);
    expect(px(img, 0, 0)).toEqual([248, 216, 8, 255]);
    expect(px(img, 15, 15)).toEqual([248, 216, 8, 255]);
  });
});

describe('export_sheet', () => {
  /** 32×32 6프레임: 프레임 0의 (0,0)을 칠한 뒤 5번 복제한다 */
  async function sixFrames(): Promise<void> {
    await paint(0, 0, '#080808');
    for (let i = 0; i < 5; i += 1) await run({ type: 'frame.duplicate' });
    expect((await ctx.target.summary()).frames).toHaveLength(6);
  }

  it("32×32 6프레임 문서에서 export_sheet {path: 'out/run-sheet.png'}은 ok이고 PNG가 192×32, out/run-sheet.json의 meta.image가 'run-sheet.png', meta.size가 {w: 192, h: 32}, frames 길이가 6이다. {path: 'out/g.png', layout: 'grid', columns: 3}은 96×64다. {layout: 'grid'}(columns 없음)는 isError이고 문구에 'columns'가 있다", async () => {
    await sixFrames();
    const body = await expectOk('export_sheet', { path: 'out/run-sheet.png' });
    const pngAbs = rootPath('out', 'run-sheet.png');
    const jsonAbs = rootPath('out', 'run-sheet.json');
    const img = decodePng(pngAbs);
    expect([img.width, img.height]).toEqual([192, 32]);
    // 프레임 5의 (0,0)은 시트 x = 160
    expect(px(img, 160, 0)).toEqual([8, 8, 8, 255]);
    expect(px(img, 161, 0)).toEqual([0, 0, 0, 0]);

    const json: unknown = JSON.parse(readFileSync(jsonAbs, 'utf8'));
    expect(isRecord(json)).toBe(true);
    if (!isRecord(json)) return;
    const meta = json.meta;
    expect(isRecord(meta) ? meta.image : null).toBe('run-sheet.png');
    expect(isRecord(meta) ? meta.size : null).toEqual({ w: 192, h: 32 });
    expect(Array.isArray(json.frames) ? json.frames.length : -1).toBe(6);
    // JSON은 JSON.stringify(…, null, 2) 형식이다
    expect(readFileSync(jsonAbs, 'utf8')).toContain('\n  "frames": [');

    expect(body.png).toEqual({ path: pngAbs, bytes: statSync(pngAbs).size });
    expect(body.json).toEqual({ path: jsonAbs, bytes: statSync(jsonAbs).size });
    expect(body.size).toEqual({ w: 192, h: 32 });
    expect(body.frames).toBe(6);

    const grid = await expectOk('export_sheet', { path: 'out/g.png', layout: 'grid', columns: 3 });
    const gridImg = decodePng(rootPath('out', 'g.png'));
    expect([gridImg.width, gridImg.height]).toEqual([96, 64]);
    expect(grid.size).toEqual({ w: 96, h: 64 });

    const noColumns = await expectFailNoNewFiles('export_sheet', { path: 'out/nc.png', layout: 'grid' });
    expect(noColumns).toContain('columns');
  });

  it('export_sheet는 scale·padding을 반영하고, horizontal에 columns를 주거나 .png가 아닌 경로는 isError다', async () => {
    await sixFrames();
    const body = await expectOk('export_sheet', { path: 'pad.png', scale: 2, padding: 2 });
    const img = decodePng(rootPath('pad.png'));
    expect([img.width, img.height]).toEqual([394, 64]);
    expect(body.size).toEqual({ w: 394, h: 64 });
    // 프레임 1의 (0,0)은 시트 x = 66(64 + 간격 2), 배율 2라 2×2 화소
    expect(px(img, 66, 0)).toEqual([8, 8, 8, 255]);
    expect(px(img, 67, 1)).toEqual([8, 8, 8, 255]);
    expect(px(img, 64, 0)).toEqual([0, 0, 0, 0]);

    expect(await expectFailNoNewFiles('export_sheet', { path: 'h.png', columns: 3 })).toContain('columns');
    expect(await expectFailNoNewFiles('export_sheet', { path: 'sheet.json' })).toContain("'.png'");
    expect(await expectFailNoNewFiles('export_sheet', { path: '../s.png' })).toContain('프로젝트 폴더 밖');
  });

  it("out/b.json만 미리 있을 때 export_sheet {path: 'out/b.png'}는 isError이고 문구에 b.json의 절대 경로가 있으며 out/b.png가 생기지 않는다", async () => {
    await sixFrames();
    mkdirSync(rootPath('out'));
    writeFileSync(rootPath('out', 'b.json'), '{"keep": true}');
    const msg = await expectFailNoNewFiles('export_sheet', { path: 'out/b.png' });
    expect(msg).toContain(rootPath('out', 'b.json'));
    expect(msg).toContain('overwrite');
    expect(existsSync(rootPath('out', 'b.png'))).toBe(false);
    expect(readFileSync(rootPath('out', 'b.json'), 'utf8')).toBe('{"keep": true}');

    // overwrite: true면 두 파일을 모두 쓴다
    await expectOk('export_sheet', { path: 'out/b.png', overwrite: true });
    expect(existsSync(rootPath('out', 'b.png'))).toBe(true);
    const json: unknown = JSON.parse(readFileSync(rootPath('out', 'b.json'), 'utf8'));
    expect(isRecord(json) && isRecord(json.meta) ? json.meta.image : null).toBe('b.png');
  });
});

describe('palette_save·palette_load', () => {
  it("palette_save {path: 'out/p.gpl'} 파일이 'GIMP Palette'로 시작하고 결과 colors가 15다. palette_save {path: 'out/p.hex'} 뒤 팔레트를 대상 함수로 두 색으로 바꾸고 palette_load {path: 'out/p.hex'}를 부르면 summary.palette 길이가 15로 돌아오고 실행 취소 한 번이면 두 색이다. {path: 'out/p.txt'}(format 없음)과 {path: 'out/p.hex', format: 'gpl'}은 isError다", async () => {
    const gpl = await expectOk('palette_save', { path: 'out/p.gpl' });
    const gplAbs = rootPath('out', 'p.gpl');
    expect(readFileSync(gplAbs, 'utf8').startsWith('GIMP Palette')).toBe(true);
    expect(gpl.colors).toBe(15);
    expect(gpl.path).toBe(gplAbs);
    expect(gpl.bytes).toBe(statSync(gplAbs).size);

    const hex = await expectOk('palette_save', { path: 'out/p.hex' });
    expect(hex.colors).toBe(15);
    const hexText = readFileSync(rootPath('out', 'p.hex'), 'utf8');
    expect(hexText.split('\n').slice(0, 3)).toEqual(['080808', '181828', '282838']);

    await run({
      type: 'palette.set',
      colors: [
        { r: 1, g: 2, b: 3, a: 255 },
        { r: 4, g: 5, b: 6, a: 255 },
      ],
    });
    expect((await ctx.target.summary()).palette).toEqual(['#010203', '#040506']);

    const loaded = await expectOk('palette_load', { path: 'out/p.hex' });
    const after = await ctx.target.summary();
    expect(after.palette).toHaveLength(15);
    expect(after.palette[0]).toBe('#080808');
    expect(after.palette[14]).toBe('#182838');
    expect(loaded.palette).toEqual(after.palette);
    expect(loaded.changed).toBe(true);

    await run({ type: 'edit.undo' });
    expect((await ctx.target.summary()).palette).toEqual(['#010203', '#040506']);

    // 형식을 확장자로 정할 수 없거나 확장자와 다르면 두 도구 모두 실패한다
    expect(await expectFailNoNewFiles('palette_save', { path: 'out/p.txt' })).toContain("'.hex' 또는 '.gpl'");
    expect(await expectFailNoNewFiles('palette_save', { path: 'out/p.hex', format: 'gpl', overwrite: true })).toContain(
      "format 'gpl'",
    );
    writeFileSync(rootPath('out', 'p.txt'), '080808\n');
    expect(await expectFailNoNewFiles('palette_load', { path: 'out/p.txt' })).toContain("'.hex' 또는 '.gpl'");
    expect(await expectFailNoNewFiles('palette_load', { path: 'out/p.hex', format: 'gpl' })).toContain("format 'gpl'");
    // 실패한 불러오기는 팔레트를 바꾸지 않았다
    expect((await ctx.target.summary()).palette).toEqual(['#010203', '#040506']);
  });

  it('palette_load는 .gpl을 읽고, 없는 파일·색이 없는 파일은 isError이며 팔레트가 그대로다. palette_save는 같은 이름 파일을 overwrite 없이 덮어쓰지 않는다', async () => {
    mkdirSync(rootPath('pal'));
    writeFileSync(rootPath('pal', 'two.gpl'), 'GIMP Palette\nName: two\n#\n8 248 248\tcyan\n200 8 248\tmagenta\n');
    const body = await expectOk('palette_load', { path: 'pal/two.gpl' });
    expect(body.palette).toEqual(['#08f8f8', '#c808f8']);

    const missing = await expectFailNoNewFiles('palette_load', { path: 'pal/none.hex' });
    expect(missing).toContain(rootPath('pal', 'none.hex'));
    writeFileSync(rootPath('pal', 'empty.hex'), '\n\n');
    await expectFailNoNewFiles('palette_load', { path: 'pal/empty.hex' });
    expect((await ctx.target.summary()).palette).toEqual(['#08f8f8', '#c808f8']);

    await expectOk('palette_save', { path: 'pal/out.hex' });
    const text = readFileSync(rootPath('pal', 'out.hex'), 'utf8');
    expect(text).toBe('08f8f8\nc808f8\n');
    await run({ type: 'palette.add', color: { r: 248, g: 216, b: 8, a: 255 } });
    expect(await expectFailNoNewFiles('palette_save', { path: 'pal/out.hex' })).toContain('overwrite');
    expect(readFileSync(rootPath('pal', 'out.hex'), 'utf8')).toBe('08f8f8\nc808f8\n');
    const over = await expectOk('palette_save', { path: 'pal/out.hex', overwrite: true });
    expect(over.colors).toBe(3);
    expect(readFileSync(rootPath('pal', 'out.hex'), 'utf8')).toBe('08f8f8\nc808f8\nf8d808\n');
  });
});

describe('실패한 호출과 파일', () => {
  it('위 테스트에서 isError였던 호출은 기준 폴더와 그 부모 폴더에 새 파일을 만들지 않았다(호출 전후 폴더 목록 비교)', async () => {
    // 위 테스트들은 isError 호출마다 expectFailNoNewFiles로 같은 비교를 했다. 여기서는 그 호출들을 한 문서에서 다시 모아
    // 이미 있는 파일(덮어쓰기 거부)과 없는 파일(경로·확장자·입력 오류)을 섞은 상태에서 목록 전체를 비교한다
    await paint(0, 0, '#080808');
    for (let i = 0; i < 5; i += 1) await run({ type: 'frame.duplicate' });
    await expectOk('project_save', { path: 'out/hero.pxe.json' });
    await expectOk('export_png', { path: 'out/a.png', scale: 2 });
    mkdirSync(rootPath('keep'));
    writeFileSync(rootPath('keep', 'b.json'), '{}');
    writeFileSync(rootPath('keep', 'broken.pxe.json'), '{');
    await paint(1, 1, '#08f8f8');

    const before = snapshot();
    const failing: [McpToolName, Record<string, unknown>][] = [
      ['project_save', { path: 'out/hero.pxe.json' }],
      ['project_save', { path: 'out/hero.json' }],
      ['project_save', { path: '../x.pxe.json' }],
      ['project_save', { path: path.join(ctx.base, 'x.pxe.json') }],
      ['project_open', { path: 'out/hero.pxe.json' }],
      ['project_open', { path: 'out/none.pxe.json' }],
      ['project_open', { path: 'keep/broken.pxe.json', discard: true }],
      ['export_png', { path: 'out/a.png', scale: 2 }],
      ['export_png', { path: '../a.png' }],
      ['export_sheet', { path: 'out/g.png', layout: 'grid' }],
      ['export_sheet', { path: 'keep/b.png' }],
      ['export_sheet', { path: '../s.png' }],
      ['palette_save', { path: 'out/p.txt' }],
      ['palette_save', { path: 'out/p.hex', format: 'gpl' }],
      ['palette_load', { path: 'out/p.txt' }],
      ['palette_load', { path: 'out/p.hex', format: 'gpl' }],
    ];
    for (const [name, args] of failing) await expectFailNoNewFiles(name, args);
    expect(snapshot()).toEqual(before);
    expect(before).toEqual([
      'root/',
      'root/keep/',
      'root/keep/b.json',
      'root/keep/broken.pxe.json',
      'root/out/',
      'root/out/a.png',
      'root/out/hero.pxe.json',
    ]);
  });
});

describe('실시간 대상', () => {
  it('실시간 대상(가짜 브리지)에서도 파일은 서버가 기준 폴더에 쓰고 결과 target이 live다', async () => {
    await ctx.client.close();
    rmSync(ctx.base, { recursive: true, force: true });
    const liveTarget = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
    ctx = await setup(liveBridge(liveTarget));
    expect(ctx.target.kind).toBe('live');
    await paint(0, 0, '#080808');
    await run({ type: 'frame.duplicate' });

    const saved = await expectOk('project_save', { path: 'live/hero.pxe.json' });
    expect(saved.target).toBe('live');
    expect(saved.dirty).toBe(false);
    expect((await liveTarget.summary()).dirty).toBe(false);

    const sheet = await expectOk('export_sheet', { path: 'live/sheet.png' });
    expect(sheet.target).toBe('live');
    expect(sheet.size).toEqual({ w: 64, h: 32 });
    const json: unknown = JSON.parse(readFileSync(rootPath('live', 'sheet.json'), 'utf8'));
    expect(isRecord(json) && isRecord(json.meta) ? json.meta.image : null).toBe('sheet.png');

    const png = await expectOk('export_png', { path: 'live/one.png', layer: 0, frame: 1 });
    expect(png.target).toBe('live');
    expect(px(decodePng(rootPath('live', 'one.png')), 0, 0)).toEqual([8, 8, 8, 255]);
  });
});

// ── 대상이 바뀐 첫 호출의 실패(B42) ──
// router는 acquire에서 대상이 바뀐 사실을 한 번만 알려 준다. 그 호출이 실패해도 결과에 targetSwitched가 남아야 한다.
// 가짜 브리지의 탭을 붙였다 떼어 대상을 바꾸고, 바뀐 뒤 대상의 상태(문서·파일)는 테스트가 미리 만들어 둔다.

/** 탭을 붙였다 뗄 수 있는 가짜 브리지 */
interface SwitchableBridge {
  readonly bridge: BridgeServer;
  attach(): void;
  detach(): void;
}

function switchableBridge(live: EditorTarget, attached: boolean): SwitchableBridge {
  let current: EditorTarget | null = attached ? live : null;
  const tab = {
    id: 1,
    pageUrl: 'http://localhost:5180/',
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
    attach: () => {
      current = live;
    },
    detach: () => {
      current = null;
    },
  };
}

/** 문서를 읽기만 하면 되고, 파일 내용을 돌려주거나 문서를 바꾸는 훅 함수는 응답 없이 실패하는 탭 */
const NO_RESPONSE = '브라우저 탭이 10초 안에 응답하지 않았다(export 요청)';
function unresponsive(t: EditorTarget): EditorTarget {
  const fail = (): Promise<never> => Promise.reject(new Error(NO_RESPONSE));
  return {
    ...t,
    exportPng: fail,
    exportSheet: fail,
    celCopy: fail,
    saveProject: fail,
    loadProject: fail,
    savePalette: fail,
    loadPalette: fail,
  };
}

function must(r: ActionResult): void {
  expect(r.ok, r.message).toBe(true);
}

/** 기존 ctx를 닫고, 대상을 바꿀 수 있는 ctx로 다시 만든다. setup 끝의 acquire가 시작 대상을 router에 기억시킨다 */
async function setupSwitchable(startLive: boolean, live: EditorTarget, headless: EditorTarget): Promise<SwitchableBridge> {
  await ctx.client.close();
  rmSync(ctx.base, { recursive: true, force: true });
  const sw = switchableBridge(live, startLive);
  ctx = await setup(sw.bridge, () => headless);
  expect(ctx.target.kind).toBe(startLive ? 'live' : 'headless');
  return sw;
}

/** 대상이 바뀐 첫 호출이 실패해야 한다. 결과 모양과 파일 목록이 그대로인지 확인하고 { switched, text }를 돌려준다 */
async function expectSwitchedFail(
  name: McpToolName,
  args: Record<string, unknown>,
): Promise<{ readonly switched: string; readonly text: string }> {
  const before = snapshot();
  const r = await call(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(true);
  const switched = r.body.targetSwitched;
  expect(typeof switched, `${name} ${JSON.stringify(args)} → ${JSON.stringify(r.body)}`).toBe('string');
  const s = typeof switched === 'string' ? switched : '';
  expect(s.length).toBeGreaterThan(0);
  // 계약 McpToolKit.fail(개정 6): 문구 앞에 바뀐 사실을 두고, structuredContent에 targetSwitched를 더한다
  expect(r.text.startsWith(`대상이 바뀌었다: ${s}\n이번 호출은 실패했다: `), r.text).toBe(true);
  expect(r.body).toEqual({ ok: false, error: r.text, targetSwitched: s });
  expect(snapshot()).toEqual(before);
  return { switched: s, text: r.text };
}

describe('대상이 바뀐 첫 호출의 실패(B42)', () => {
  it("가짜 브리지로 실시간 → 헤드리스로 바뀐 첫 호출이 export_png {path: '../outside.png'}, project_save {path: 'a.txt'}, palette_load {path: '없는파일.hex'}이면 각각 isError이고 structuredContent.targetSwitched가 문자열이다", async () => {
    const cases: [McpToolName, Record<string, unknown>, string][] = [
      ['export_png', { path: '../outside.png' }, '프로젝트 폴더 밖'],
      ['project_save', { path: 'a.txt' }, "'.pxe.json'"],
      ['palette_load', { path: '없는파일.hex' }, '파일이 없다'],
    ];
    for (const [name, args, fragment] of cases) {
      const live = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
      const headless = headlessTargetApi.create();
      const sw = await setupSwitchable(true, live, headless);
      sw.detach();

      const { switched, text } = await expectSwitchedFail(name, args);
      expect(switched).toContain('헤드리스');
      expect(text).toContain(fragment);
      // 실패한 호출은 바꾸려던 파일·문서를 건드리지 않았다
      expect(existsSync(path.join(ctx.base, 'outside.png'))).toBe(false);
      expect((await headless.summary()).revision).toBe(0);

      // 알림은 바뀐 첫 호출에 한 번만 온다. 다음 호출은 헤드리스 대상을 쓰고 targetSwitched가 없다
      const next = await expectOk('export_png', { path: `next-${name}.png` });
      expect(next.target).toBe('headless');
      expect(next).not.toHaveProperty('targetSwitched');
    }
  });

  it('대상이 바뀌지 않은 호출의 실패는 targetSwitched 없이 { ok: false, error }만 싣고 문구 앞에 대상 변경 문장이 없다', async () => {
    const r = await call('project_save', { path: 'a.txt' });
    expect(r.isError).toBe(true);
    expect(r.body).toEqual({ ok: false, error: r.text });
    expect(r.text.startsWith('경로는')).toBe(true);
    expect(r.text).not.toContain('대상이 바뀌었다');
  });

  /** [설명, 도구, 인자, 문구 조각, 바뀐 뒤 대상과 파일을 준비하는 함수] */
  type SwitchCase = readonly [
    string,
    McpToolName,
    Record<string, unknown>,
    string,
    ((t: EditorTarget) => Promise<void>) | null,
  ];
  const write = (rel: string, text: string): void => {
    const abs = rootPath(rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  const cases: readonly SwitchCase[] = [
    ['project_save 확장자', 'project_save', { path: 'a.txt' }, "'.pxe.json'", null],
    ['project_save 폴더 밖', 'project_save', { path: '../x.pxe.json' }, '프로젝트 폴더 밖', null],
    ['project_save 덮어쓰기 거부', 'project_save', { path: 'have.pxe.json' }, 'overwrite', async () => write('have.pxe.json', '{}')],
    ['project_open 없는 파일', 'project_open', { path: 'none.pxe.json' }, '파일이 없다', null],
    ['project_open 폴더 밖', 'project_open', { path: '../x.pxe.json' }, '프로젝트 폴더 밖', null],
    [
      'project_open 저장 안 한 변경',
      'project_open',
      { path: 'keep.pxe.json' },
      'discard',
      async (t) => {
        write('keep.pxe.json', '{}');
        must(await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 0, y: 0 }));
      },
    ],
    [
      'project_open 깨진 파일(expectOk)',
      'project_open',
      { path: 'broken.pxe.json', discard: true },
      '프로젝트 파일을 열지 못했다',
      async () => write('broken.pxe.json', '{'),
    ],
    ['export_png 확장자', 'export_png', { path: 'a.jpg' }, "'.png'", null],
    ['export_png 레이어 범위', 'export_png', { path: 'a.png', layer: 3 }, '레이어 3이 없다', null],
    ['export_png 프레임 범위', 'export_png', { path: 'a.png', frame: 2 }, '프레임 2가 없다', null],
    ['export_png 덮어쓰기 거부', 'export_png', { path: 'have.png' }, 'overwrite', async () => write('have.png', 'x')],
    ['export_sheet 확장자', 'export_sheet', { path: 'sheet.json' }, "'.png'", null],
    ['export_sheet grid에 columns 없음', 'export_sheet', { path: 's.png', layout: 'grid' }, "layout 'grid'", null],
    ['export_sheet horizontal에 columns', 'export_sheet', { path: 's.png', columns: 2 }, "layout 'horizontal'", null],
    [
      'export_sheet 크기 초과',
      'export_sheet',
      { path: 'big.png', scale: 16 },
      '너무 크다',
      async (t) => {
        // 512×512 두 프레임을 16배로 가로 한 줄에 놓으면 16384×8192로 상한 8192×8192를 넘는다
        must(await t.run({ type: 'document.new', options: { width: 512, height: 512 } }));
        must(await t.run({ type: 'frame.duplicate' }));
      },
    ],
    ['export_sheet 폴더 밖', 'export_sheet', { path: '../s.png' }, '시트 PNG를 쓸 수 없다', null],
    ['export_sheet JSON 덮어쓰기 거부', 'export_sheet', { path: 'b.png' }, '시트 JSON을 쓸 수 없다', async () => write('b.json', '{}')],
    ['palette_save 확장자', 'palette_save', { path: 'p.txt' }, "'.hex' 또는 '.gpl'", null],
    ['palette_save format 다름', 'palette_save', { path: 'p.hex', format: 'gpl' }, "format 'gpl'", null],
    ['palette_save 덮어쓰기 거부', 'palette_save', { path: 'have.hex' }, 'overwrite', async () => write('have.hex', '080808\n')],
    ['palette_load 확장자', 'palette_load', { path: 'p.txt' }, "'.hex' 또는 '.gpl'", async () => write('p.txt', '080808\n')],
    ['palette_load format 다름', 'palette_load', { path: 'p.hex', format: 'gpl' }, "format 'gpl'", async () => write('p.hex', '080808\n')],
    ['palette_load 없는 파일', 'palette_load', { path: 'none.hex' }, '파일이 없다', null],
    ['palette_load 색 없는 파일(expectOk)', 'palette_load', { path: 'empty.hex' }, '팔레트 파일을 불러오지 못했다', async () => write('empty.hex', '\n\n')],
  ];

  for (const [label, name, args, fragment, prepare] of cases) {
    it(`헤드리스 → 실시간으로 바뀐 첫 호출: ${label}도 isError이고 targetSwitched가 문자열이며 문구에 '${fragment}'가 있다(acquire 뒤 모든 실패에 acq)`, async () => {
      const live = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
      const sw = await setupSwitchable(false, live, headlessTargetApi.create());
      if (prepare !== null) await prepare(live);
      const hashBefore = await live.celHash();
      const revBefore = (await live.summary()).revision;
      sw.attach();

      const { switched, text } = await expectSwitchedFail(name, args);
      expect(switched).toContain('브라우저 탭');
      expect(text).toContain(fragment);
      // 실패한 호출은 탭 문서를 바꾸지 않았다
      expect(await live.celHash()).toBe(hashBefore);
      expect((await live.summary()).revision).toBe(revBefore);
      // 바뀐 사실은 이미 알렸으므로 다음 acquire에는 없다
      expect(ctx.router.acquire('editor_status').switched).toBeNull();
    });
  }

  it('대상이 바뀐 첫 호출에서 탭이 응답하지 않거나 훅 함수가 Error를 던지면(여섯 도구 모두) isError이고 targetSwitched가 문자열이며 파일을 쓰지 않는다', async () => {
    const calls: [McpToolName, Record<string, unknown>][] = [
      ['project_save', { path: 'h.pxe.json' }],
      ['project_open', { path: 'h-in.pxe.json', discard: true }],
      ['export_png', { path: 'h.png' }],
      ['export_png', { path: 'h-layer.png', layer: 0 }],
      ['export_sheet', { path: 'h-sheet.png' }],
      ['palette_save', { path: 'h.hex' }],
      ['palette_load', { path: 'h-in.hex' }],
    ];
    for (const [name, args] of calls) {
      const engine = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
      const sw = await setupSwitchable(false, unresponsive(engine), headlessTargetApi.create());
      // 읽을 파일은 있어야 훅 함수까지 간다
      writeFileSync(rootPath('h-in.pxe.json'), '{}');
      writeFileSync(rootPath('h-in.hex'), '080808\n');
      sw.attach();

      const { switched, text } = await expectSwitchedFail(name, args);
      expect(switched).toContain('브라우저 탭');
      expect(text).toContain(NO_RESPONSE);
      expect(listTree(ctx.files.root)).toEqual(['h-in.hex', 'h-in.pxe.json']);
    }
  });
});
