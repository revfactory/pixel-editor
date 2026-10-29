// QA 확인용(tools-read 1회차). 구현 담당 테스트가 다루지 않은 경계를 직접 확인한다.
// - 정의 크기·설명 길이를 독립적으로 잰다
// - hint가 알려 준 인자를 되풀이해 따라가면 요청 영역 전체를 정확히 한 번씩 읽는지
// - 색이 가장 많은 64×64 격자에서도 결과 텍스트가 20,000자 이하인지
// - 훅이 던지는 실패(2048 상한)·live 고정인데 탭 없음에서도 isError이고 문서가 그대로인지
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PIXEL_MAP_CHARS, PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { readTools } from '../../src/mcp/tools-read';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, TargetMode } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function setup(bridge: BridgeServer | null = null, initialMode?: TargetMode) {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(path.join(TMP, 'qa-tools-read-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create(), initialMode });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  readTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { client, router };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
}

function sc(r: CallToolResult): Record<string, unknown> {
  expect(r.isError ?? false, JSON.stringify(r.content)).toBe(false);
  if (r.structuredContent === undefined) throw new Error('no structuredContent');
  return r.structuredContent;
}

function text0(r: CallToolResult): string {
  const c = r.content[0];
  if (c === undefined || c.type !== 'text') throw new Error('content[0] not text');
  return c.text;
}

const RECT_RE = /\{x: (\d+), y: (\d+), width: (\d+), height: (\d+)\}/g;

/** {} 또는 주어진 인자에서 시작해 hint가 알려 준 인자를 모두 따라가며 읽은 rect를 모은다 */
async function followHints(client: Client, start: Record<string, unknown>) {
  const queue: Record<string, unknown>[] = [start];
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  let calls = 0;
  while (queue.length > 0) {
    const args = queue.shift() ?? {};
    calls++;
    if (calls > 500) throw new Error('hint 따라가기가 끝나지 않는다');
    const b = sc(await call(client, 'read_pixel_map', args));
    const rect = b.rect as { x: number; y: number; w: number; h: number };
    rects.push(rect);
    if (b.truncatedFrom !== null) {
      const hint = String(b.hint);
      const found = [...hint.matchAll(RECT_RE)];
      expect(found.length, hint).toBeGreaterThan(0);
      for (const m of found) queue.push({ x: Number(m[1]), y: Number(m[2]), width: Number(m[3]), height: Number(m[4]) });
    } else {
      expect('hint' in b).toBe(false);
    }
  }
  return rects;
}

function coverCount(rects: { x: number; y: number; w: number; h: number }[], W: number, H: number): Int32Array {
  const cov = new Int32Array(W * H);
  for (const r of rects) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) cov[y * W + x]++;
  return cov;
}

describe('QA probe: tools-read', () => {
  it('정의 크기와 설명 길이를 독립적으로 잰다', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const descLens = tools.map((t) => [t.name, (t.description ?? '').length]);
    const paramLens: [string, number][] = [];
    for (const t of tools) {
      for (const [k, p] of Object.entries(t.inputSchema.properties ?? {})) {
        const d = typeof p === 'object' && p !== null && 'description' in p ? String(p.description) : '';
        paramLens.push([`${t.name}.${k}`, d.length]);
      }
    }
    process.stderr.write(`[probe] size=${size} budget=${MCP_TOOL_JSON_BUDGET.read}\n`);
    process.stderr.write(`[probe] desc=${JSON.stringify(descLens)}\n`);
    process.stderr.write(`[probe] params=${JSON.stringify(paramLens)}\n`);
    const vi = tools.find((t) => t.name === 'view_image');
    process.stderr.write(`[probe] view_image.frame=${JSON.stringify(vi?.inputSchema.properties?.frame)}\n`);
    process.stderr.write(`[probe] view_image.layer=${JSON.stringify(vi?.inputSchema.properties?.layer)}\n`);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.read);
  });

  it('hint를 되풀이해 따라가면 요청 영역의 모든 화소를 정확히 한 번 읽는다(256×256, 200×130, 130×70 시작 (5,3))', async () => {
    const { client, router } = await setup();
    const t = router.acquire('editor_status').target;
    for (const [W, H, start] of [
      [256, 256, {}],
      [200, 130, {}],
      [130, 70, { x: 5, y: 3 }],
      [512, 512, {}],
    ] as const) {
      expect((await t.run({ type: 'document.new', options: { width: W, height: H } })).ok).toBe(true);
      const rects = await followHints(client, start);
      const cov = coverCount(rects, W, H);
      const sx = 'x' in start ? start.x : 0;
      const sy = 'y' in start ? start.y : 0;
      let zeroInside = 0;
      let multi = 0;
      let outside = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const c = cov[y * W + x];
          const inside = x >= sx && y >= sy;
          if (inside && c === 0) zeroInside++;
          if (c > 1) multi++;
          if (!inside && c > 0) outside++;
        }
      }
      process.stderr.write(`[probe] ${W}x${H} start=${JSON.stringify(start)} calls=${rects.length} zero=${zeroInside} multi=${multi} outside=${outside}\n`);
      expect([zeroInside, multi, outside]).toEqual([0, 0, 0]);
    }
  });

  it('색이 가장 많은 64×64 격자(팔레트 밖 반투명 색으로 문자 모두 사용)도 결과 텍스트가 20,000자 이하다', async () => {
    const { client, router } = await setup();
    const t = router.acquire('editor_status').target;
    expect((await t.run({ type: 'document.new', options: { width: 64, height: 64 } })).ok).toBe(true);
    const s = await t.summary();
    // 팔레트가 문자 앞부분을 차지하므로 남은 문자 수만큼 팔레트 밖 색을 쓴다
    const paletteLen = (s as unknown as { palette?: unknown[] }).palette?.length ?? 15;
    const extra = PIXEL_MAP_CHARS.length - Math.min(paletteLen, PIXEL_MAP_CHARS.length);
    const legend: Record<string, string> = {};
    const keys = PIXEL_MAP_CHARS.slice(0, extra);
    for (let i = 0; i < extra; i++) {
      const v = (i + 1).toString(16).padStart(2, '0');
      legend[keys[i]] = `#${v}${v}${v}7f`;
    }
    const rows: string[] = [];
    for (let y = 0; y < 64; y++) {
      let line = '';
      for (let x = 0; x < 64; x++) line += keys[(y * 64 + x) % extra];
      rows.push(line);
    }
    expect((await t.drawPixelMap({ rows, legend, x: 0, y: 0 })).ok).toBe(true);
    const r = await call(client, 'read_pixel_map', {});
    const b = sc(r);
    const len = text0(r).length;
    process.stderr.write(`[probe] worst text length=${len} legendKeys=${Object.keys(b.legend as object).length} palette=${paletteLen}\n`);
    expect(len).toBeLessThanOrEqual(20000);
  });

  it('명시한 width·height가 문서를 넘으면 문서 안으로 잘라 읽고 hint가 없다', async () => {
    const { client } = await setup();
    const b = sc(await call(client, 'read_pixel_map', { x: 30, y: 30, width: 512, height: 512 }));
    expect(b.rect).toEqual({ x: 30, y: 30, w: 2, h: 2 });
    expect(b.truncatedFrom).toBeNull();
    expect('hint' in b).toBe(false);
  });

  it('훅이 던지는 실패(2048 상한)와 스키마 실패 뒤에도 revision·undoDepth가 그대로다', async () => {
    const { client, router } = await setup();
    const t = router.acquire('editor_status').target;
    expect((await t.run({ type: 'document.new', options: { width: 512, height: 512 } })).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect((await t.run({ type: 'frame.add' })).ok).toBe(true);
    const before = await t.summary();
    const big = await call(client, 'view_image', { frame: 'all' });
    expect(big.isError).toBe(true);
    process.stderr.write(`[probe] 2048 msg=${text0(big)}\n`);
    const badFrame = await call(client, 'view_image', { frame: 'ALL' });
    expect(badFrame.isError).toBe(true);
    process.stderr.write(`[probe] frame ALL msg=${text0(badFrame)}\n`);
    const one = await call(client, 'view_image', { frame: 5, maxSize: 1024 });
    expect(sc(one)).toMatchObject({ width: 1024, height: 1024, scale: 2, frames: [5] });
    const after = await t.summary();
    expect([after.revision, after.undoDepth, after.redoDepth, after.dirty, after.activeFrame]).toEqual([
      before.revision,
      before.undoDepth,
      before.redoDepth,
      before.dirty,
      before.activeFrame,
    ]);
  });

  it("live 고정인데 탭이 없으면 네 도구 모두 예외 없이 isError이고 문구에 'npm run dev'가 있다", async () => {
    const noTabs: BridgeServer = {
      port: () => 5199,
      listening: () => true,
      error: () => null,
      tabs: () => [],
      // 계약(BridgeServer.target): 호환 탭이 없으면 null
      target: () => null,
      onTabsChanged: () => () => undefined,
      close: async () => undefined,
    };
    const { client } = await setup(noTabs, 'live');
    for (const [name, args] of [
      ['read_pixel_map', {}],
      ['pixel_read', { points: [{ x: 0, y: 0 }] }],
      ['cel_inspect', {}],
      ['view_image', {}],
    ] as const) {
      const r = await call(client, name, args);
      expect(r.isError, name).toBe(true);
      expect(text0(r), name).toContain('npm run dev');
    }
  });

  it('가짜 브리지(live)에서 pixel_read 256점을 한 번에 읽는다', async () => {
    const live: EditorTarget = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
    const bridge: BridgeServer = {
      port: () => 5199,
      listening: () => true,
      error: () => null,
      tabs: () => [{ id: 1, pageUrl: 'http://localhost:5180/', connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true }],
      target: () => live,
      onTabsChanged: () => () => undefined,
      close: async () => undefined,
    };
    const { client } = await setup(bridge);
    const points = Array.from({ length: 256 }, (_, i) => ({ x: i % 32, y: Math.floor(i / 32) }));
    const b = sc(await call(client, 'pixel_read', { points }));
    expect(b.target).toBe('live');
    expect((b.pixels as unknown[]).length).toBe(256);
    const tooMany = await call(client, 'pixel_read', { points: [...points, { x: 0, y: 0 }] });
    expect(tooMany.isError).toBe(true);
  });

  it("view_image {frame: 'all', layer: 0}은 모든 프레임에서 그 레이어만 그린다", async () => {
    const { client, router } = await setup();
    const t = router.acquire('editor_status').target;
    expect((await t.run({ type: 'frame.add' })).ok).toBe(true);
    const b = sc(await call(client, 'view_image', { frame: 'all', layer: 0, maxSize: 256 }));
    expect(b.frames).toEqual([0, 1]);
  });
});
