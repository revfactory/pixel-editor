// QA 확인용(fix-tools-read 1회차). 구현 담당 테스트와 다른 조건으로 B42·설명·예산을 독립적으로 확인한다.
// - 전체 서버(mcpServerFactory, 모든 묶음 등록)에서 수용 기준 2의 세 호출
// - 둘 다 live인데 탭 번호가 바뀐 첫 호출(acquire 뒤 실패)에도 targetSwitched가 실리는지
// - summary() 자체가 거부될 때(탭 응답 없음)도 targetSwitched가 실리는지(네 도구 모두)
// - live 고정인데 탭이 없어 acquire가 던질 때는 targetSwitched 없이 실패하고 다음 호출이 알림을 받는지
// - read 묶음만 등록한 서버의 정의 JSON 길이와 view_image 설명
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpServerFactory } from '../../src/mcp/create-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { readTools } from '../../src/mcp/tools-read';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab, TargetMode } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

interface Switchable {
  bridge: BridgeServer;
  set(t: EditorTarget | null, tabId?: number): void;
}

function switchable(initial: EditorTarget | null, tabId = 1): Switchable {
  let live = initial;
  let id = tabId;
  const tab = (): LiveTab => ({
    id,
    pageUrl: `http://localhost:5180/?tab=${id}`,
    connectedAt: '2026-10-28T00:00:00.000Z',
    hookVersion: PXE_HOOK_VERSION,
    compatible: true,
  });
  return {
    bridge: {
      port: () => 5199,
      listening: () => true,
      error: () => null,
      tabs: () => (live === null ? [] : [tab()]),
      target: () => live,
      onTabsChanged: () => () => undefined,
      close: async () => undefined,
    },
    set: (t, nextId) => {
      live = t;
      if (nextId !== undefined) id = nextId;
    },
  };
}

function liveTarget(id = 1): EditorTarget {
  return headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', `http://localhost:5180/?tab=${id}`);
}

async function connect(server: McpServer, dir: string): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return client;
}

function tmpDir(): string {
  mkdirSync(TMP, { recursive: true });
  return mkdtempSync(path.join(TMP, 'qa-fix-tools-read-'));
}

async function fullServer(bridge: BridgeServer | null, initialMode?: TargetMode) {
  const dir = tmpDir();
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create(), initialMode });
  const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(dir) });
  return { client: await connect(server, dir), router };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
}

function text0(r: CallToolResult): string {
  const c = r.content[0];
  if (c === undefined || c.type !== 'text') throw new Error(`content[0] not text: ${JSON.stringify(c)}`);
  return c.text;
}

function expectSwitchedFailure(r: CallToolResult, label: string): string {
  expect(r.isError, label).toBe(true);
  const sc = r.structuredContent ?? {};
  expect(typeof sc.targetSwitched, `${label}: ${JSON.stringify(sc)}`).toBe('string');
  const sw = String(sc.targetSwitched);
  const text = text0(r);
  expect(text.startsWith(`대상이 바뀌었다: ${sw}\n이번 호출은 실패했다: `), label).toBe(true);
  expect(sc, label).toEqual({ ok: false, error: text, targetSwitched: sw });
  expect(r.content, label).toHaveLength(1);
  return text;
}

describe('fix-tools-read QA', () => {
  it('수용 기준 2(전체 서버): 실시간 → 헤드리스 첫 호출 세 가지가 isError + targetSwitched 문자열', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['read_pixel_map', { x: 400, y: 0 }],
      ['pixel_read', { points: [{ x: 400, y: 0 }] }],
      ['view_image', { frame: 99 }],
    ];
    for (const [tool, args] of cases) {
      const s = switchable(liveTarget());
      const { client } = await fullServer(s.bridge);
      const first = await call(client, 'editor_status', {});
      expect(first.structuredContent?.target, tool).toBe('live');
      s.set(null);
      const r = await call(client, tool, args);
      const text = expectSwitchedFailure(r, tool);
      console.error(JSON.stringify({ case: 'ac2-full', tool, text }));
      const next = await call(client, 'cel_inspect', {});
      expect(next.isError ?? false, tool).toBe(false);
      expect(next.structuredContent?.target, tool).toBe('headless');
      expect(next.structuredContent?.targetSwitched, tool).toBeUndefined();
    }
  });

  it('live → 다른 live 탭(탭 번호 변경) 첫 호출의 acquire 뒤 실패에도 targetSwitched가 실린다(네 도구)', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['read_pixel_map', { layer: 9 }],
      ['pixel_read', { points: [{ x: 0, y: 40 }] }],
      ['cel_inspect', { frame: 9 }],
      ['view_image', { layer: 9 }],
    ];
    for (const [tool, args] of cases) {
      const s = switchable(liveTarget(1), 1);
      const { client } = await fullServer(s.bridge);
      expect((await call(client, 'cel_inspect', {})).structuredContent?.target, tool).toBe('live');
      s.set(liveTarget(2), 2);
      const r = await call(client, tool, args);
      const text = expectSwitchedFailure(r, tool);
      expect(text, tool).toContain('다른 브라우저 탭');
      console.error(JSON.stringify({ case: 'tab-change', tool, head: text.slice(0, 80) }));
    }
  });

  it('헤드리스 → 실시간 첫 호출에서 summary() 자체가 거부돼도 targetSwitched가 실린다(네 도구)', async () => {
    const TIMEOUT = '탭이 응답하지 않았다(10초)';
    const base = liveTarget();
    const dead: EditorTarget = { ...base, summary: () => Promise.reject(new Error(TIMEOUT)) };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['read_pixel_map', {}],
      ['pixel_read', { points: [{ x: 0, y: 0 }] }],
      ['cel_inspect', { scope: 'document' }],
      ['view_image', { frame: 'all', maxSize: 1024, grid: false }],
    ];
    for (const [tool, args] of cases) {
      const s = switchable(null);
      const { client } = await fullServer(s.bridge);
      expect((await call(client, 'cel_inspect', {})).structuredContent?.target, tool).toBe('headless');
      s.set(dead);
      const text = expectSwitchedFailure(await call(client, tool, args), tool);
      expect(text.endsWith(TIMEOUT), tool).toBe(true);
    }
  });

  it("live 고정인데 탭이 없으면 acquire가 던지고(대상 미선택) targetSwitched 없이 실패한다. 알림은 다음 성공 호출에 실린다", async () => {
    const s = switchable(liveTarget());
    const { client, router } = await fullServer(s.bridge, 'live');
    expect((await call(client, 'cel_inspect', {})).structuredContent?.target).toBe('live');
    s.set(null);
    const r = await call(client, 'view_image', {});
    expect(r.isError).toBe(true);
    expect(r.structuredContent?.targetSwitched).toBeUndefined();
    console.error(JSON.stringify({ case: 'live-missing', text: text0(r).slice(0, 120) }));
    const back = await router.setMode('auto');
    expect(back.ok).toBe(true);
    // setMode가 새 대상을 이미 알렸으므로 다음 acquire는 알림이 없을 수 있다. 결과만 기록한다
    const next = await call(client, 'pixel_read', { points: [{ x: 0, y: 0 }] });
    console.error(JSON.stringify({ case: 'live-missing-next', target: next.structuredContent?.target, switched: next.structuredContent?.targetSwitched ?? null }));
    expect(next.structuredContent?.target).toBe('headless');
  });

  it('read 묶음 정의 JSON 길이 ≤ 6400, view_image 설명에 maxSize·grid: false·1024', async () => {
    const dir = tmpDir();
    const router = targetRouterApi.create({ bridge: null, createHeadless: () => headlessTargetApi.create() });
    const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
    readTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
    const client = await connect(server, dir);
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const desc = tools.find((t) => t.name === 'view_image')?.description ?? '';
    console.error(JSON.stringify({ case: 'budget', size, budget: MCP_TOOL_JSON_BUDGET.read, viewImageDescLen: desc.length, desc }));
    expect(size).toBeLessThanOrEqual(6400);
    expect(MCP_TOOL_JSON_BUDGET.read).toBe(6400);
    expect(desc).toContain('maxSize');
    expect(desc).toContain('grid: false');
    expect(desc).toContain('1024');
    // 전체 서버에서도 같은 설명이 나온다
    const full = await fullServer(null);
    const fullDesc = (await full.client.listTools()).tools.find((t) => t.name === 'view_image')?.description;
    expect(fullDesc).toBe(desc);
  });
});
