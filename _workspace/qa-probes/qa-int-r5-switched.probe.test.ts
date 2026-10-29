// 통합 검증(개정 5) 확인용: 대상이 바뀐 첫 호출이 처리 함수의 입력 검사에서 실패하면 targetSwitched가 남는가(경계 B42).
// 전체 서버(mcpServerFactory, 도구 31개)를 InMemoryTransport로 잇고, 가짜 브리지로 탭 연결·끊김을 흉내 낸다.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpServerFactory } from '../../src/mcp/create-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import type { BridgeServer, EditorTarget, LiveTab } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
mkdirSync(TMP, { recursive: true });
const dir = mkdtempSync(path.join(TMP, 'qa-int-r5-switched-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function setup() {
  let live: EditorTarget | null = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', 'http://localhost:5180/');
  const liveTarget = live;
  const tab: LiveTab = { id: 1, pageUrl: 'http://localhost:5180/', connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true };
  const bridge: BridgeServer = {
    port: () => 5199, listening: () => true, error: () => null,
    tabs: () => (live === null ? [] : [tab]), target: () => live,
    onTabsChanged: () => () => undefined, close: async () => undefined,
  };
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(dir) });
  return { server, detach: () => { live = null; }, attach: () => { live = liveTarget; } };
}

async function connect(server: ReturnType<typeof setup>['server']) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  return client;
}

type R = { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ type: string; text?: string }> };
const text = (r: R) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

// 처리 함수 안(acquire 뒤)에서 실패하는 호출. 스키마 검사는 통과한다
const FAILING: Array<[string, Record<string, unknown>]> = [
  ['draw_stroke', { tool: 'pen', points: [{ x: 500, y: 0 }] }],
  ['draw_pixel_map', { rows: ['Z'], legend: { K: '#080808' } }],
  ['layer_edit', { op: 'select', layer: 7 }],
  ['frame_edit', { op: 'select', frame: 7 }],
  ['read_pixel_map', { x: 400, y: 0 }],
  ['pixel_read', { points: [{ x: 400, y: 0 }] }],
  ['export_png', { path: '../outside.png' }],
  ['doc_rename', { name: '   ' }],
];

describe('대상이 바뀐 첫 호출이 입력 검사에서 실패할 때 targetSwitched', () => {
  for (const [tool, args] of FAILING) {
    it(`${tool}: 실시간 → 헤드리스`, async () => {
      const s = setup();
      const client = await connect(s.server);
      const first = (await client.callTool({ name: 'editor_status', arguments: {} })) as R;
      expect(first.structuredContent?.target).toBe('live');
      s.detach();
      const failed = (await client.callTool({ name: tool, arguments: args })) as R;
      const next = (await client.callTool({ name: 'pixel_read', arguments: { points: [{ x: 0, y: 0 }] } })) as R;
      // 관찰값을 기록한다
      console.error(JSON.stringify({ tool, failedIsError: failed.isError, failedHasSwitched: failed.structuredContent?.targetSwitched !== undefined || text(failed).includes('대상이 바뀌었다'), nextTarget: next.structuredContent?.target, nextHasSwitched: next.structuredContent?.targetSwitched !== undefined }));
      expect(failed.isError).toBe(true);
      expect(next.structuredContent?.target).toBe('headless');
      // 계약 의도(D51): 실패한 호출이든 다음 호출이든 한 번은 대상이 바뀐 사실을 알려야 한다
      const informed = failed.structuredContent?.targetSwitched !== undefined || text(failed).includes('대상이 바뀌었다') || next.structuredContent?.targetSwitched !== undefined;
      expect.soft(informed, `${tool}: 대상 변경 알림이 사라졌다`).toBe(true);
      await client.close();
    });
  }
});
