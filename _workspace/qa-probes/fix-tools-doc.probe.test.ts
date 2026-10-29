// QA 확인용(fix-tools-doc 1회차). 항목 테스트가 다루지 않은 경계를 실제 도구로 확인한다.
// - 수용 기준 5를 문장 그대로: layer_edit·frame_edit·selection_edit 도구(struct·draw 묶음)로 준비한 뒤 edit_undo·edit_redo 결과와 editor_status를 비교
// - doc 묶음 정의 JSON 길이(예산 7200) 측정
// - palette 대소문자 차이('#FF0000'·'#ff0000')도 같은 색으로 빼는지
// - 헤드리스 → 실시간으로 바뀐 첫 autosave_resolve(배너 없음)가 run을 부르지 않고 targetSwitched를 싣는지
// - 실시간 → 헤드리스 방향 transfer(옮길 곳 = 헤드리스가 dirty)도 discard 없이 거부되고 discard: true면 옮기는지
// - editor_target에 discard만 주고 transfer를 주지 않은 경우의 결과 문구
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Action } from '../../src/core/types';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { docTools } from '../../src/mcp/tools-doc';
import { drawTools } from '../../src/mcp/tools-draw';
import { structTools } from '../../src/mcp/tools-struct';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolGroup, TargetRouter } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
const LIVE_URL = 'http://localhost:5180/';

interface S {
  client: Client;
  router: TargetRouter;
  dir: string;
}
const opened: S[] = [];
beforeAll(() => mkdirSync(TMP, { recursive: true }));
afterEach(async () => {
  for (const s of opened.splice(0)) {
    await s.client.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

function bridgeOf(initial: EditorTarget | null) {
  let live = initial;
  const tab: LiveTab = { id: 1, pageUrl: LIVE_URL, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true };
  const bridge: BridgeServer = {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => (live === null ? [] : [tab]),
    target: () => live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return { bridge, attach: (t: EditorTarget) => (live = t), detach: () => (live = null) };
}

function fakeLive(): EditorTarget {
  return headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
}

async function open(groups: readonly McpToolGroup[], bridge: BridgeServer | null = null): Promise<S> {
  const dir = mkdtempSync(path.join(TMP, 'qa-fix-tools-doc-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  for (const g of groups) g.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  const s = { client, router, dir };
  opened.push(s);
  return s;
}

type Body = Record<string, unknown>;
async function call(s: S, name: string, args: Body = {}) {
  const r = await s.client.callTool({ name, arguments: args });
  const content = r.content as Array<{ type: string; text?: string }>;
  return {
    isError: r.isError === true,
    body: (r.structuredContent ?? {}) as Body,
    text: content.map((c) => c.text ?? '').join('\n'),
  };
}

describe('fix-tools-doc QA', () => {
  it('수용 기준 5(문장 그대로): layer_edit add → remove {layer: 1} → edit_undo 결과의 세 필드가 editor_status summary와 같고 edit_redo에도 있다', async () => {
    const s = await open([docTools, structTools, drawTools]);
    expect((await call(s, 'frame_edit', { op: 'add' })).isError).toBe(false);
    const sel = await call(s, 'selection_edit', { op: 'set', x: 1, y: 2, width: 3, height: 4 });
    expect(sel.isError, sel.text).toBe(false);
    const add = await call(s, 'layer_edit', { op: 'add' });
    expect(add.isError, add.text).toBe(false);
    const rm = await call(s, 'layer_edit', { op: 'remove', layer: 1 });
    expect(rm.isError, rm.text).toBe(false);
    const u = await call(s, 'edit_undo');
    console.error(JSON.stringify({ undo: u.body }));
    expect(u.isError, u.text).toBe(false);
    expect(u.body).toHaveProperty('activeLayerIndex');
    expect(u.body).toHaveProperty('activeFrame');
    expect(u.body).toHaveProperty('selection');
    const st = await call(s, 'editor_status');
    const sum = st.body.summary as Body;
    console.error(JSON.stringify({ status: { layers: (sum.layers as unknown[]).length, a: sum.activeLayerIndex, f: sum.activeFrame, sel: sum.selection } }));
    expect(u.body.activeLayerIndex).toBe(sum.activeLayerIndex);
    expect(u.body.activeFrame).toBe(sum.activeFrame);
    expect(u.body.selection).toEqual(sum.selection);
    expect(sum.selection).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(sum.activeFrame).toBe(1);
    expect((sum.layers as unknown[]).length).toBe(2);
    const r = await call(s, 'edit_redo');
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toHaveProperty('activeLayerIndex');
    expect(r.body).toHaveProperty('activeFrame');
    expect(r.body).toHaveProperty('selection');
    const st2 = (await call(s, 'editor_status')).body.summary as Body;
    expect(r.body.activeLayerIndex).toBe(st2.activeLayerIndex);
    expect(r.body.activeFrame).toBe(st2.activeFrame);
    expect(r.body.selection).toEqual(st2.selection);
  });

  it('doc 묶음 정의 JSON 길이를 잰다(예산 이하)', async () => {
    const s = await open([docTools]);
    const { tools } = await s.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    console.error(JSON.stringify({ docJsonLength: size, budget: MCP_TOOL_JSON_BUDGET.doc }));
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.doc);
  });

  it("palette 대소문자만 다른 색('#FF0000'·'#ff0000')도 같은 색으로 빼거나, 스키마가 대문자를 거부한다", async () => {
    const s = await open([docTools]);
    const r = await call(s, 'doc_new', { width: 4, height: 4, palette: ['#FF0000', '#ff0000', '#ff0000FF'] });
    console.error(JSON.stringify({ upper: { isError: r.isError, skipped: r.body.skippedDuplicates, text: r.isError ? r.text : '' } }));
    if (!r.isError) {
      expect(r.body.skippedDuplicates).toBe(2);
      const st = (await call(s, 'editor_status')).body.summary as Body;
      expect(st.palette).toEqual(['#ff0000']);
    }
  });

  it('헤드리스 → 실시간으로 바뀐 첫 autosave_resolve(배너 없음)는 run을 부르지 않고 targetSwitched를 싣는다', async () => {
    const b = bridgeOf(null);
    const s = await open([docTools], b.bridge);
    expect((await call(s, 'editor_status')).body.target).toBe('headless');
    const base = fakeLive();
    const runs: Action[] = [];
    const live: EditorTarget = {
      ...base,
      run: async (a: Action) => {
        runs.push(a);
        return base.run(a);
      },
    };
    b.attach(live);
    const r = await call(s, 'autosave_resolve', { op: 'discard' });
    expect(r.isError).toBe(true);
    expect(typeof r.body.targetSwitched).toBe('string');
    expect(r.text.startsWith('대상이 바뀌었다: ')).toBe(true);
    expect(r.text).toContain('배너');
    expect(r.text).toContain('summary.autosave');
    expect(runs).toEqual([]);
  });

  it('실시간 → 헤드리스 transfer: 옮길 곳(헤드리스)이 dirty면 discard 없이 거부하고 모드 그대로, discard: true면 옮기고 dirty', async () => {
    const live = fakeLive();
    const s = await open([docTools], bridgeOf(live).bridge);
    // 헤드리스 문서를 dirty로 만든다
    expect((await call(s, 'editor_target', { mode: 'headless' })).isError).toBe(false);
    expect((await call(s, 'doc_rename', { name: 'hl' })).isError).toBe(false);
    expect((await call(s, 'editor_target', { mode: 'live' })).isError).toBe(false);
    expect((await call(s, 'doc_rename', { name: 'tab' })).isError).toBe(false);
    const refused = await call(s, 'editor_target', { mode: 'headless', transfer: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('저장하지 않은 변경');
    expect(refused.text).toContain('discard');
    expect((await call(s, 'editor_status')).body).toHaveProperty('status.mode', 'live');
    const moved = await call(s, 'editor_target', { mode: 'headless', transfer: true, discard: true });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.body.transferred).toBe(true);
    const st = (await call(s, 'editor_status')).body;
    expect(st.target).toBe('headless');
    expect(st).toHaveProperty('summary.name', 'tab');
    expect(st).toHaveProperty('summary.dirty', true);
  });

  it('editor_target에 transfer 없이 discard만 주면 옮기지 않고, 결과 message가 그 사실을 알린다', async () => {
    const live = fakeLive();
    const s = await open([docTools], bridgeOf(live).bridge);
    expect((await call(s, 'editor_target', { mode: 'headless' })).isError).toBe(false);
    const r = await call(s, 'editor_target', { mode: 'live', discard: true });
    console.error(JSON.stringify({ discardOnly: { isError: r.isError, transferred: r.body.transferred, message: r.body.message } }));
    expect(r.isError).toBe(false);
    expect(r.body.transferred).toBe(false);
    expect(String(r.body.message)).toContain('옮기지 않았다');
  });
});
