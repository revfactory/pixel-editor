// QA 확인용(tools-doc 2회차). 1회차 major(대상이 바뀐 첫 호출이 실패하면 targetSwitched가 사라짐) 수정의 경계를 직접 확인한다.
// - SDK 입력 검사에서 막힌 호출은 acquire 전이라 알림을 소비하지 않는지
// - 호출 전 요약(before) 읽기가 거부될 때, Error가 아닌 값으로 거부될 때도 알림이 오는지
// - editor_target으로 직접 바꾼 뒤에는 다음 실패에 알림이 중복되지 않는지
// - 헤드리스 → 실시간 → 헤드리스로 두 번 바뀔 때 각 첫 호출이 알림을 싣는지
// - 실패 결과의 content가 텍스트 한 덩어리이고 structuredContent.error와 같은지
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { docTools } from '../../src/mcp/tools-doc';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab, TargetRouter } from '../../src/mcp/types';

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

function mutableBridge(): { bridge: BridgeServer; set(live: EditorTarget | null): void } {
  let live: EditorTarget | null = null;
  const tabs = (): LiveTab[] =>
    live === null
      ? []
      : [{ id: 1, pageUrl: LIVE_URL, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true }];
  return {
    bridge: {
      port: () => 5199,
      listening: () => true,
      error: () => null,
      tabs,
      target: () => live,
      onTabsChanged: () => () => undefined,
      close: async () => undefined,
    },
    set(v) {
      live = v;
    },
  };
}

const fakeLive = (): EditorTarget => headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);

async function open(bridge: BridgeServer | null): Promise<S> {
  const dir = mkdtempSync(path.join(TMP, 'qa-tools-doc-r2-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  docTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  const s = { client, router, dir };
  opened.push(s);
  return s;
}

async function call(s: S, name: string, args: Record<string, unknown> = {}) {
  const r = await s.client.callTool({ name, arguments: args });
  const content = r.content as { type: string; text?: string }[];
  const text = content.map((c) => c.text ?? '').join('\n');
  return { isError: r.isError === true, body: (r.structuredContent ?? {}) as Record<string, unknown>, text, content };
}

describe('QA tools-doc 2회차: targetSwitched 경계', () => {
  it('SDK 입력 검사에서 막힌 첫 호출은 acquire 전이라 알림을 소비하지 않고, 다음 정상 호출이 알림을 싣는다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    expect(s.router.acquire('editor_status').target.kind).toBe('headless');
    m.set(fakeLive());
    const bad = await call(s, 'doc_new', { width: 0, height: 16 });
    process.stderr.write(`QA r2 schema-fail: ${bad.text}\n`);
    expect(bad.isError).toBe(true);
    expect(bad.body).not.toHaveProperty('targetSwitched');
    const next = await call(s, 'doc_rename', { name: 'a' });
    expect(next.isError).toBe(false);
    expect(String(next.body.targetSwitched)).toContain(LIVE_URL);
  });

  it('바뀐 첫 doc_new에서 탭 요약(before) 읽기가 거부되어도 isError에 알림과 이유가 함께 온다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    s.router.acquire('editor_status');
    const base = fakeLive();
    m.set({ ...base, summary: () => Promise.reject(new Error('탭 응답 시간 초과')) });
    const r = await call(s, 'doc_new', { width: 16, height: 16, discard: true });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('탭 응답 시간 초과');
    expect(r.text).toContain('실시간');
    expect(String(r.body.targetSwitched)).toContain(LIVE_URL);
    expect((await base.summary()).width).toBe(32);
  });

  it('Error가 아닌 값으로 거부되어도 문구에 그 값과 알림이 온다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    s.router.acquire('editor_status');
    m.set({ ...fakeLive(), run: () => Promise.reject('문자열 거부') });
    const r = await call(s, 'notice_set', { op: 'show', text: 'x' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('문자열 거부');
    expect(String(r.body.targetSwitched)).toContain('실시간');
  });

  it('editor_target으로 직접 바꾼 뒤 첫 실패에는 알림이 중복되지 않는다', async () => {
    const m = mutableBridge();
    m.set(fakeLive());
    const s = await open(m.bridge);
    const st = await call(s, 'editor_status');
    expect(st.body.target).toBe('live');
    const t = await call(s, 'editor_target', { mode: 'headless' });
    expect(t.isError).toBe(false);
    process.stderr.write(`QA r2 target-msg: ${String(t.body.message)}\n`);
    const u = await call(s, 'edit_undo');
    expect(u.isError).toBe(true);
    expect(u.body).toEqual({ ok: false, error: u.text });
  });

  it('헤드리스 → 실시간 → 헤드리스로 두 번 바뀌면 각 첫 호출(실패·성공)이 알림을 싣는다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    await call(s, 'editor_status');
    m.set(fakeLive());
    const f1 = await call(s, 'edit_redo');
    expect(f1.isError).toBe(true);
    expect(String(f1.body.targetSwitched)).toContain('실시간');
    m.set(null);
    const f2 = await call(s, 'doc_rename', { name: 'h' });
    expect(f2.isError).toBe(false);
    expect(f2.body.target).toBe('headless');
    expect(String(f2.body.targetSwitched)).toContain('헤드리스');
    m.set(fakeLive());
    const f3 = await call(s, 'autosave_resolve', { op: 'discard' });
    expect(f3.isError).toBe(true);
    process.stderr.write(`QA r2 autosave-live: ${f3.text}\n`);
    expect(String(f3.body.targetSwitched)).toContain('실시간');
  });

  it('알림을 실은 실패 결과는 content가 텍스트 한 덩어리이고 error와 같으며 ok false다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    const h = s.router.acquire('editor_status').target;
    await h.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } });
    m.set(fakeLive());
    // 실시간 탭 문서도 dirty로 만들어 dirty 거부가 나게 한다
    const live = m.bridge.target();
    if (live === null) throw new Error('no live');
    await live.drawPixelMap({ rows: ['K'], legend: { K: '#08f8f8' }, x: 1, y: 1 });
    const r = await call(s, 'doc_new', { width: 16, height: 16 });
    process.stderr.write(`QA r2 dirty-switched: ${r.text}\n`);
    expect(r.isError).toBe(true);
    expect(r.content).toHaveLength(1);
    expect(r.content[0].type).toBe('text');
    expect(r.body.ok).toBe(false);
    expect(r.body.error).toBe(r.text);
    expect(Object.keys(r.body).sort()).toEqual(['error', 'ok', 'targetSwitched']);
    expect(r.text.startsWith('대상이 바뀌었다: ')).toBe(true);
    expect(r.text).toContain('이번 호출은 실패했다: ');
    expect(r.text).toContain('discard');
    expect(r.text).toContain('project_save');
  });
});
