// QA 확인용(tools-doc 1회차). 구현 담당 테스트가 다루지 않는 경계를 직접 확인한다.
// - 정의 크기·설명 길이 실측
// - 오류 문구 원문(색 형식, live 고정, 되돌릴 단계 없음)
// - 대상 전환 알림(targetSwitched)과 문서 옮기기 실패 경로
// - JSON 왕복(실시간 대상 흉내)에서 doc_new palette·undo 동작
// - hover가 null이 아닐 때도 summary에서 빠지는지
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
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab, TargetMode, TargetRouter } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
const LIVE_URL = 'http://localhost:5180/';

interface S {
  client: Client;
  router: TargetRouter;
  dir: string;
}
const open_: S[] = [];
beforeAll(() => mkdirSync(TMP, { recursive: true }));
afterEach(async () => {
  for (const s of open_.splice(0)) {
    await s.client.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

/** 탭을 테스트 도중 붙였다 뗄 수 있는 가짜 브리지 */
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

/** 브리지처럼 인자·결과를 JSON으로 왕복시키는 실시간 대상 */
function jsonLive(): EditorTarget {
  const inner = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
  const wrapped: Record<string, unknown> = { kind: 'live', label: LIVE_URL };
  for (const [k, v] of Object.entries(inner)) {
    if (typeof v !== 'function') continue;
    wrapped[k] = async (...a: unknown[]) => {
      const args = JSON.parse(JSON.stringify(a)) as unknown[];
      const r: unknown = await (v as (...x: unknown[]) => Promise<unknown>)(...args);
      return r === undefined ? undefined : JSON.parse(JSON.stringify(r));
    };
  }
  return wrapped as unknown as EditorTarget;
}

async function open(bridge: BridgeServer | null, initialMode?: TargetMode): Promise<S> {
  const dir = mkdtempSync(path.join(TMP, 'qa-tools-doc-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create(), initialMode });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  docTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  const s = { client, router, dir };
  open_.push(s);
  return s;
}

async function call(s: S, name: string, args: Record<string, unknown> = {}) {
  const r = await s.client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');
  return { isError: r.isError === true, body: (r.structuredContent ?? {}) as Record<string, unknown>, text };
}

describe('QA tools-doc', () => {
  it('정의 크기·설명 길이 실측', async () => {
    const s = await open(null);
    const { tools } = await s.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const descs = tools.map((t) => [t.name, (t.description ?? '').length] as const);
    const avg = descs.reduce((n, [, l]) => n + l, 0) / descs.length;
    const params = tools.flatMap((t) =>
      Object.entries(t.inputSchema.properties ?? {}).map(([k, v]) => [`${t.name}.${k}`, String((v as { description?: string }).description ?? '').length] as const),
    );
    process.stderr.write(`QA size=${size} budget=${MCP_TOOL_JSON_BUDGET.doc} avgDesc=${avg.toFixed(1)}\n`);
    process.stderr.write(`QA descs=${JSON.stringify(descs)}\n`);
    process.stderr.write(`QA params=${JSON.stringify(params)}\n`);
    process.stderr.write(`QA schemas=${JSON.stringify(tools.map((t) => [t.name, t.inputSchema]))}\n`);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.doc);
  });

  it('오류 문구 원문', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    const red = await call(s, 'doc_new', { width: 16, height: 16, palette: ['red'] });
    const zero = await call(s, 'doc_new', { width: 0, height: 16 });
    const live = await call(s, 'editor_target', { mode: 'live' });
    const undo = await call(s, 'edit_undo');
    const redo = await call(s, 'edit_redo');
    const auto = await call(s, 'autosave_resolve', { op: 'restore' });
    const clear = await call(s, 'notice_set', { op: 'clear', text: 'x', level: 'warn' });
    for (const [k, r] of Object.entries({ red, zero, live, undo, redo, auto, clear })) {
      process.stderr.write(`QA err ${k}: isError=${r.isError} text=${r.text}\n`);
    }
    expect(live.text).toContain('npm run dev');
    expect(live.text).toContain('editor_target');
    expect(live.text).toContain('auto');
    expect(clear.text).toContain('text와 level');
  });

  it('bridge null(명세의 테스트 준비)일 때 editor_status reason', async () => {
    const s = await open(null);
    const r = await call(s, 'editor_status');
    process.stderr.write(`QA bridge-null reason=${JSON.stringify((r.body.status as { reason: string }).reason)}\n`);
    expect(r.isError).toBe(false);
  });

  it('targetSwitched: 탭이 붙고 떨어질 때 첫 호출에 알린다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    const a = await call(s, 'doc_rename', { name: 'h1' });
    expect(a.body.target).toBe('headless');
    expect(a.body).not.toHaveProperty('targetSwitched');
    const live = jsonLive();
    m.set(live);
    const st = await call(s, 'editor_status');
    process.stderr.write(`QA switched->live: ${String(st.body.targetSwitched)}\n`);
    expect(st.body.target).toBe('live');
    expect(String(st.body.targetSwitched)).toContain('실시간');
    const st2 = await call(s, 'editor_status');
    expect(st2.body).not.toHaveProperty('targetSwitched');
    m.set(null);
    const n = await call(s, 'doc_new', { width: 8, height: 8, discard: true });
    process.stderr.write(`QA switched->headless: ${String(n.body.targetSwitched)}\n`);
    expect(n.body.target).toBe('headless');
    expect(String(n.body.targetSwitched)).toContain('헤드리스');
  });

  it('JSON 왕복 실시간 대상에서 doc_new palette·rename·undo·redo·notice', async () => {
    const m = mutableBridge();
    const live = jsonLive();
    m.set(live);
    const s = await open(m.bridge);
    const n = await call(s, 'doc_new', { width: 20, height: 10, name: '  hero  ', palette: ['#080808', '#08f8f880'] });
    expect(n.isError).toBe(false);
    expect(n.body).toMatchObject({ target: 'live', width: 20, height: 10, name: 'hero', undoDepth: 0, dirty: false });
    expect((await live.summary()).palette).toEqual(['#080808', '#08f8f880']);
    await live.drawPixelMap({ rows: ['KK'], legend: { K: '#080808' }, x: 0, y: 0 });
    const h1 = await live.celHash();
    await live.drawPixelMap({ rows: ['K'], legend: { K: '#08f8f8' }, x: 5, y: 5 });
    const u = await call(s, 'edit_undo', { steps: 1 });
    expect(u.body).toMatchObject({ target: 'live', undone: 1, undoDepth: 1, redoDepth: 1 });
    expect(await live.celHash()).toBe(h1);
    const r = await call(s, 'edit_redo');
    expect(r.body).toMatchObject({ redone: 1, redoDepth: 0 });
    const ns = await call(s, 'notice_set', { op: 'show', text: '작업 중', level: 'warn' });
    expect(ns.body.notice).toBe('작업 중');
    expect((await live.summary()).notice).toBe('작업 중');
  });

  it('hover가 null이 아닐 때도 summary에서 빠진다', async () => {
    const s = await open(null);
    const t = s.router.acquire('editor_status').target;
    const hr = await t.run({ type: 'hover.set', point: { x: 3, y: 4 } });
    expect(hr.ok).toBe(true);
    expect((await t.summary()).hover).toEqual({ x: 3, y: 4 });
    const st = await call(s, 'editor_status');
    expect(st.body.summary).not.toHaveProperty('hover');
    expect(st.text).not.toContain('"hover"');
  });

  it('문서 옮기기 실패: 모드는 바뀌고 isError, 문구에 이유', async () => {
    const m = mutableBridge();
    const base = jsonLive();
    const broken: EditorTarget = { ...base, loadProject: async () => ({ ok: false, message: '깨진 프로젝트' }) };
    m.set(broken);
    const s = await open(m.bridge, 'headless');
    const r = await call(s, 'editor_target', { mode: 'live', transfer: true });
    process.stderr.write(`QA transfer-fail: isError=${r.isError} text=${r.text}\n`);
    expect(r.isError).toBe(true);
    expect(r.text).toContain('깨진 프로젝트');
    const st = await call(s, 'editor_status');
    expect(st.body).toHaveProperty('status.mode', 'live');
  });

  it('dirty 문서에서 doc_new 거부 문구 원문과 실시간 대상의 dirty 판정', async () => {
    const s = await open(null);
    const t = s.router.acquire('editor_status').target;
    await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } });
    const r = await call(s, 'doc_new', { width: 16, height: 16 });
    process.stderr.write(`QA dirty: ${r.text}\n`);
    expect(r.isError).toBe(true);
    // 실행 취소로 처음 상태가 되면 dirty가 풀려 doc_new가 통과하는지
    await call(s, 'edit_undo');
    const sum = await t.summary();
    process.stderr.write(`QA after-undo dirty=${sum.dirty} rev=${sum.revision}\n`);
  });
});

describe('QA tools-doc: 대상이 바뀐 첫 호출이 실패하면 targetSwitched가 사라진다', () => {
  it('헤드리스 작업 중 탭이 붙은 뒤 doc_new가 dirty로 거부되면 전환 알림 없이 끝나고, discard 재시도가 탭 문서를 지운다', async () => {
    const m = mutableBridge();
    const s = await open(m.bridge);
    // Claude가 헤드리스에서 작업 중(dirty)
    const h = s.router.acquire('editor_status').target;
    expect(h.kind).toBe('headless');
    await h.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } });
    // 사람이 탭을 열고 그림을 그려 둔 상태로 연결된다
    const live = jsonLive();
    await live.drawPixelMap({ rows: ['MMMM'], legend: { M: '#f800f8' }, x: 2, y: 2 });
    const humanHash = await live.celHash();
    m.set(live);
    const first = await call(s, 'doc_new', { width: 16, height: 16 });
    process.stderr.write(`QA lost-switch first: isError=${first.isError} text=${first.text}\n`);
    expect(first.isError).toBe(true);
    const firstMentionsSwitch = first.text.includes('실시간') || first.text.includes('탭');
    const second = await call(s, 'doc_new', { width: 16, height: 16, discard: true });
    process.stderr.write(`QA lost-switch second: target=${String(second.body.target)} targetSwitched=${String(second.body.targetSwitched)}\n`);
    const liveAfter = await live.summary();
    const humanLost = (await live.celHash()) !== humanHash && liveAfter.width === 16;
    process.stderr.write(`QA lost-switch firstMentionsSwitch=${firstMentionsSwitch} secondHasSwitch=${'targetSwitched' in second.body} humanDocReplaced=${humanLost} liveUndoDepth=${liveAfter.undoDepth}\n`);
  });
});
