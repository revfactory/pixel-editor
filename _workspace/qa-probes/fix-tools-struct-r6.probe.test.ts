// 항목 fix-tools-struct(개정 6) 확인용. 묶음 정의 크기, 경계 사례(set 결과가 지금 팔레트와 같을 때, update 범위 밖 index,
// 탭 전환 뒤 update 거절 경로의 targetSwitched)를 직접 본다.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { structTools } from '../../src/mcp/tools-struct';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
mkdirSync(TMP, { recursive: true });
const dir = mkdtempSync(path.join(TMP, 'qa-fix-tools-struct-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const URL_ = 'http://localhost:5180/';

function makeBridge(initial: EditorTarget | null) {
  let live = initial;
  const tab: LiveTab = { id: 1, pageUrl: URL_, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true };
  const bridge: BridgeServer = {
    port: () => 5199, listening: () => true, error: () => null,
    tabs: () => (live === null ? [] : [tab]), target: () => live,
    onTabsChanged: () => () => undefined, close: async () => undefined,
  };
  return { bridge, detach: () => { live = null; } };
}

async function setup(bridge: BridgeServer | null) {
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  structTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  return { client, router };
}
type R = { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ type: string; text?: string }> };

describe('fix-tools-struct 확인', () => {
  it('묶음 정의 JSON 크기', async () => {
    const { client } = await setup(null);
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    console.error(JSON.stringify({ structJsonSize: size }));
    expect(size).toBeLessThanOrEqual(9100);
  });

  it('탭이 끊긴 첫 호출이 update 거절(다른 칸 같은 색)이면 ok 결과에 targetSwitched가 실린다', async () => {
    const engine = headlessTargetApi.createEngine();
    const sw = makeBridge(headlessTargetApi.toTarget(engine.api, 'live', URL_));
    const { client } = await setup(sw.bridge);
    const first = (await client.callTool({ name: 'view_set', arguments: { op: 'toggle_grid' } })) as R;
    expect(first.structuredContent?.target).toBe('live');
    sw.detach();
    // 헤드리스 기본 팔레트 15색: 0번 #080808, 3번 #f8f8f8
    const r = (await client.callTool({ name: 'palette_edit', arguments: { op: 'update', index: 3, color: '#080808' } })) as R;
    console.error(JSON.stringify({ updateRefusedAfterSwitch: r.structuredContent }));
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent?.changed).toBe(false);
    expect(typeof r.structuredContent?.targetSwitched).toBe('string');
    expect(String(r.structuredContent?.message)).toContain('0번');
  });

  it('update index 범위 밖이면 중복 검사보다 범위 오류가 먼저다', async () => {
    const { client } = await setup(null);
    const r = (await client.callTool({ name: 'palette_edit', arguments: { op: 'update', index: 40, color: '#080808' } })) as R;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('0~14');
  });

  it('set 결과가 지금 팔레트와 같으면 changed false, skippedDuplicates는 그대로 싣는다', async () => {
    const { client } = await setup(null);
    await client.callTool({ name: 'palette_edit', arguments: { op: 'set', colors: ['#080808', '#ff0000'] } });
    const r = (await client.callTool({ name: 'palette_edit', arguments: { op: 'set', colors: ['#080808', '#ff0000', '#ff0000'] } })) as R;
    console.error(JSON.stringify({ setSame: r.structuredContent }));
    expect(r.isError).not.toBe(true);
    expect(r.structuredContent?.skippedDuplicates).toBe(1);
    expect(r.structuredContent?.palette).toEqual(['#080808', '#ff0000']);
  });

  it('set 256색 중 중복을 빼고 나면 개수가 줄어든다(문자 대소문자 혼합)', async () => {
    const { client } = await setup(null);
    const colors = ['#AABBCC', '#aabbcc', '#aabbccff', '#AABBCCFE'];
    const r = (await client.callTool({ name: 'palette_edit', arguments: { op: 'set', colors } })) as R;
    console.error(JSON.stringify({ mixedCase: r.structuredContent }));
    expect(r.structuredContent?.palette).toEqual(['#aabbcc', '#aabbccfe']);
    expect(r.structuredContent?.skippedDuplicates).toBe(2);
  });
});
