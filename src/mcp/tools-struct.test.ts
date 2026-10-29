// tools-struct 수용 기준 검사. 결과 JSON과 함께 같은 대상의 summary·getPixel·celHash로 상태를 확인한다.
// 기대값(팔레트 색, 레이어 이름, 문구 조각)은 계산하지 않고 직접 적는다.
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트마다 지운다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../debug/types';
import type { DebugSummary, PxeDebugApi } from '../debug/types';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { toolKit } from './tool-kit';
import { structTools } from './tools-struct';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_GROUPS, MCP_TOOL_INFO, MCP_TOOL_JSON_BUDGET } from './types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolName, TargetRouter } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const LIVE_URL = 'http://localhost:5180/';

interface Harness {
  readonly client: Client;
  readonly router: TargetRouter;
  readonly registered: readonly McpToolName[];
  /** 헤드리스 대상을 만든 횟수 */
  readonly headlessCreated: () => number;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

/** 테스트마다 새 라우터·서버·클라이언트를 만든다. bridge가 null이면 헤드리스만 쓴다 */
async function setup(bridge: BridgeServer | null = null): Promise<Harness> {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(path.join(TMP_BASE, 'tools-struct-'));
  let created = 0;
  const router = targetRouterApi.create({
    bridge,
    createHeadless: () => {
      created += 1;
      return headlessTargetApi.create();
    },
  });
  const files = mcpFilesApi.create(dir);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const registered = structTools.register(server, { router, files, kit: toolKit });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-struct-test', version: '1' });
  await client.connect(clientSide);
  cleanups.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { client, router, registered, headlessCreated: () => created };
}

/** 도구가 일하는 대상(테스트 준비 그림과 상태 확인용) */
function targetOf(h: Harness): EditorTarget {
  return h.router.acquire('editor_status').target;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface Called {
  readonly isError: boolean;
  /** content[0].text */
  readonly text: string;
  /** structuredContent */
  readonly body: Record<string, unknown>;
}

async function call(h: Harness, name: McpToolName, args: Record<string, unknown>): Promise<Called> {
  const r = await h.client.callTool({ name, arguments: args });
  const content: unknown[] = Array.isArray(r.content) ? r.content : [];
  const first = content[0];
  const text = isRecord(first) && typeof first.text === 'string' ? first.text : '';
  const body = isRecord(r.structuredContent) ? r.structuredContent : {};
  return { isError: r.isError === true, text, body };
}

/** 성공해야 하는 호출. 실패하면 문구를 보여 주며 테스트를 끝낸다 */
async function ok(h: Harness, name: McpToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await call(h, name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
  expect(r.body.ok).toBe(true);
  return r.body;
}

/** 실패해야 하는 호출. 문구(content[0].text)를 돌려준다 */
async function failText(h: Harness, name: McpToolName, args: Record<string, unknown>): Promise<string> {
  const r = await call(h, name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)}는 실패해야 한다`).toBe(true);
  return r.text;
}

function layerNames(s: DebugSummary): string[] {
  return s.layers.map((l) => l.name);
}

/** 가장 최근에 접속한 호환 탭이 하나 있는 가짜 브리지. 그 탭은 헤드리스 엔진 훅을 실시간 대상처럼 감싼 것이다 */
function liveBridge(api: PxeDebugApi): BridgeServer {
  const target = headlessTargetApi.toTarget(api, 'live', LIVE_URL);
  const tab: LiveTab = {
    id: 1,
    pageUrl: LIVE_URL,
    connectedAt: '2026-10-28T00:00:00.000Z',
    hookVersion: PXE_HOOK_VERSION,
    compatible: true,
  };
  return {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => [tab],
    target: () => target,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
}

// ─────────────────────────────────────────────────────────────
// 등록·스키마·크기·파일 규칙
// ─────────────────────────────────────────────────────────────

describe('등록과 도구 정의', () => {
  it("listTools()의 도구 이름 집합이 MCP_TOOL_GROUPS['struct']와 같고(6개), register가 돌려준 배열도 같다", async () => {
    const h = await setup();
    const { tools } = await h.client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(['frame_edit', 'layer_edit', 'onion_set', 'palette_edit', 'preview_set', 'view_set']);
    expect(names).toEqual([...MCP_TOOL_GROUPS.struct].sort());
    expect(tools).toHaveLength(6);
    expect(h.registered).toEqual(['layer_edit', 'frame_edit', 'palette_edit', 'view_set', 'onion_set', 'preview_set']);
    expect(h.registered).toEqual(MCP_TOOL_GROUPS.struct);
  });

  it("모든 도구의 inputSchema.type이 'object'이고 최상위에 anyOf·oneOf가 없으며 모든 properties에 description이 있다. 도구 description은 100자 이상이다. title이 MCP_TOOL_INFO의 title이고, annotations가 readOnly 도구는 readOnlyHint true, 나머지는 destructiveHint가 MCP_TOOL_INFO의 destructive 값이다", async () => {
    const h = await setup();
    const { tools } = await h.client.listTools();
    expect(tools).toHaveLength(6);
    for (const tool of tools) {
      const name = tool.name;
      expect(tool.inputSchema.type, name).toBe('object');
      expect(Object.keys(tool.inputSchema), name).not.toContain('anyOf');
      expect(Object.keys(tool.inputSchema), name).not.toContain('oneOf');
      const props = tool.inputSchema.properties ?? {};
      expect(Object.keys(props).length, name).toBeGreaterThan(0);
      for (const [prop, schema] of Object.entries(props)) {
        const description: unknown = isRecord(schema) ? schema.description : undefined;
        expect(typeof description, `${name}.${prop}`).toBe('string');
        expect(String(description).length, `${name}.${prop}`).toBeGreaterThan(0);
      }
      expect((tool.description ?? '').length, name).toBeGreaterThanOrEqual(100);
      const toolName = MCP_TOOL_GROUPS.struct.find((n) => n === name);
      if (toolName === undefined) throw new Error(`struct 묶음에 없는 도구가 등록됐다: ${name}`);
      const info = MCP_TOOL_INFO[toolName];
      expect(tool.title, name).toBe(info.title);
      if (info.readOnly) {
        expect(tool.annotations?.readOnlyHint, name).toBe(true);
      } else {
        expect(tool.annotations?.destructiveHint, name).toBe(info.destructive);
      }
    }
    // 계약 표 값을 직접 적어 둔다: 레이어·프레임 삭제가 있는 두 도구만 destructive
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('layer_edit')?.annotations).toEqual({ destructiveHint: true });
    expect(byName.get('frame_edit')?.annotations).toEqual({ destructiveHint: true });
    expect(byName.get('palette_edit')?.annotations).toEqual({ destructiveHint: false });
    expect(byName.get('view_set')?.annotations).toEqual({ destructiveHint: false });
    expect(byName.get('onion_set')?.annotations).toEqual({ destructiveHint: false });
    expect(byName.get('preview_set')?.annotations).toEqual({ destructiveHint: false });
    expect(byName.get('layer_edit')?.title).toBe('레이어 편집');
    expect(byName.get('preview_set')?.title).toBe('미리보기 재생');
  });

  it("JSON.stringify((await client.listTools()).tools, null, 2).length가 MCP_TOOL_JSON_BUDGET['struct'] 이하다", async () => {
    const h = await setup();
    const { tools } = await h.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    expect(MCP_TOOL_JSON_BUDGET.struct).toBe(9100);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.struct);
    // 설명을 빼먹어 크기가 지나치게 작아지는 경우도 잡는다(도구 6개, 설명 평균 200자 안팎)
    expect(size).toBeGreaterThan(5000);
  });

  it('src/mcp/tools-struct.ts에 다른 tools-*.ts import와 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const src = readFileSync(path.join(PROJECT_ROOT, 'src', 'mcp', 'tools-struct.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]\.\/tools-/);
    expect(src).not.toMatch(/import\(\s*['"]\.\/tools-/);
    expect(src).not.toMatch(/console\.(log|info|debug)\s*\(/);
    // 검색이 실제로 import 줄을 읽는지 확인한다
    expect(src).toMatch(/from '\.\/types'/);
  });
});

// ─────────────────────────────────────────────────────────────
// layer_edit
// ─────────────────────────────────────────────────────────────

describe('layer_edit', () => {
  it("layer_edit {op: 'add'} 뒤 layers 길이 2, activeLayerIndex 1이고 실행 취소 한 번이면 길이 1이다. {op: 'set_props', layer: 1, name: '몸', visible: false} 뒤 layers[1]이 name '몸', visible false다. {op: 'move', layer: 1, toIndex: 0} 뒤 layers[0].name이 '몸'이다. {op: 'select', layer: 1} 뒤 activeLayerIndex 1이다", async () => {
    const h = await setup();
    const t = targetOf(h);
    // 레이어 0의 (0,0)에 검정 한 점. 레이어 순서가 바뀌어도 그림이 그 레이어를 따라가는지 본다
    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } })).ok).toBe(true);
    const s0 = await t.summary();
    expect(s0.undoDepth).toBe(1);

    const added = await ok(h, 'layer_edit', { op: 'add' });
    expect(added.target).toBe('headless');
    expect(added.changed).toBe(true);
    expect(added.undoDepth).toBe(2);
    expect(added.activeLayerIndex).toBe(1);
    expect(added.layers).toEqual([
      { index: 0, id: 'l1', name: '레이어 1', visible: true, opacity: 1 },
      { index: 1, id: 'l2', name: '레이어 2', visible: true, opacity: 1 },
    ]);
    const s1 = await t.summary();
    expect(s1.layers).toHaveLength(2);
    expect(s1.activeLayerIndex).toBe(1);

    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    const s2 = await t.summary();
    expect(s2.layers).toHaveLength(1);
    expect(s2.undoDepth).toBe(1);

    await ok(h, 'layer_edit', { op: 'add' });
    const props = await ok(h, 'layer_edit', { op: 'set_props', layer: 1, name: '몸', visible: false });
    expect(props.changed).toBe(true);
    const s3 = await t.summary();
    expect(s3.layers[1].name).toBe('몸');
    expect(s3.layers[1].visible).toBe(false);
    expect(s3.layers[0].name).toBe('레이어 1');

    const moved = await ok(h, 'layer_edit', { op: 'move', layer: 1, toIndex: 0 });
    const s4 = await t.summary();
    expect(layerNames(s4)).toEqual(['몸', '레이어 1']);
    expect(s4.layers[0].name).toBe('몸');
    expect(moved.layers).toEqual([
      { index: 0, id: s3.layers[1].id, name: '몸', visible: false, opacity: 1 },
      { index: 1, id: 'l1', name: '레이어 1', visible: true, opacity: 1 },
    ]);
    // 검정 점은 원래 레이어(이제 인덱스 1)에 있다
    expect(await t.getPixel(0, 0, { layer: 1 })).toBe('#080808');
    expect(await t.getPixel(0, 0, { layer: 0 })).toBe('#00000000');
    // 활성 레이어는 옮긴 레이어를 따라가 0이 된다
    expect(s4.activeLayerIndex).toBe(0);

    const selected = await ok(h, 'layer_edit', { op: 'select', layer: 1 });
    expect(selected.activeLayerIndex).toBe(1);
    const s5 = await t.summary();
    expect(s5.activeLayerIndex).toBe(1);
    expect(s5.activeLayerId).toBe('l1');
    // 선택은 실행 취소 기록을 남기지 않는다
    expect(s5.undoDepth).toBe(s4.undoDepth);
  });

  it("set_props에서 layer를 생략하면 활성 레이어의 불투명도를 바꾸고, 바꾸는 호출 하나는 실행 취소 한 단계다", async () => {
    const h = await setup();
    const t = targetOf(h);
    const r = await ok(h, 'layer_edit', { op: 'set_props', opacity: 0.5 });
    expect(r.undoDepth).toBe(1);
    expect((await t.summary()).layers[0].opacity).toBe(0.5);
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect((await t.summary()).layers[0].opacity).toBe(1);
  });

  it("layer_edit {op: 'remove', layer: 0}은 레이어를 하나 지운다. 레이어가 하나일 때 {op: 'remove'}는 isError이고 문구에 '마지막'이 있다. {op: 'move', layer: 0}(toIndex 없음)은 문구에 'toIndex', {op: 'add', name: 'x'}는 문구에 'set_props', {op: 'select', layer: 5}는 문구에 \"0 '\"이 있는 isError다", async () => {
    const h = await setup();
    const t = targetOf(h);
    expect((await t.drawPixelMap({ rows: ['KK', 'KK'], legend: { K: '#080808' } }, { layer: 0 })).ok).toBe(true);
    const hashBefore = await t.celHash({ layer: 0 });
    await ok(h, 'layer_edit', { op: 'add' });
    expect((await t.summary()).layers).toHaveLength(2);

    const removed = await ok(h, 'layer_edit', { op: 'remove', layer: 0 });
    expect(removed.changed).toBe(true);
    const s1 = await t.summary();
    expect(s1.layers).toHaveLength(1);
    expect(s1.layers[0].id).toBe('l2');
    expect(removed.layers).toEqual([{ index: 0, id: 'l2', name: '레이어 2', visible: true, opacity: 1 }]);

    // 실행 취소 한 번이면 지운 레이어가 그림째 돌아온다
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    const s2 = await t.summary();
    expect(layerNames(s2)).toEqual(['레이어 1', '레이어 2']);
    expect(await t.celHash({ layer: 0 })).toBe(hashBefore);
    expect((await t.run({ type: 'edit.redo' })).ok).toBe(true);
    expect((await t.summary()).layers).toHaveLength(1);

    const last = await failText(h, 'layer_edit', { op: 'remove' });
    expect(last).toContain('마지막');
    expect((await t.summary()).layers).toHaveLength(1);

    await ok(h, 'layer_edit', { op: 'add' });
    const sBeforeErrors = await t.summary();
    expect(sBeforeErrors.layers).toHaveLength(2);

    const noTo = await failText(h, 'layer_edit', { op: 'move', layer: 0 });
    expect(noTo).toContain('toIndex');
    expect(noTo).toContain("op 'move'에는 toIndex 값이 필요하다");

    const addName = await failText(h, 'layer_edit', { op: 'add', name: 'x' });
    expect(addName).toContain('set_props');
    expect(addName).toContain("op 'add'에서는 name 값을 받지 않는다");

    const badSelect = await failText(h, 'layer_edit', { op: 'select', layer: 5 });
    expect(badSelect).toContain("0 '");
    expect(badSelect).toContain("0 '레이어 2'(l2)");

    // 실패한 호출은 문서를 바꾸지 않는다(이름 'x' 레이어가 생기지 않았다)
    const sAfterErrors = await t.summary();
    expect(sAfterErrors.layers).toEqual(sBeforeErrors.layers);
    expect(sAfterErrors.revision).toBe(sBeforeErrors.revision);
  });

  it('move의 toIndex가 레이어 수를 넘으면 isError이고 문구에 허용 범위가 있다. set_props에 바꿀 값이 없으면 isError다', async () => {
    const h = await setup();
    await ok(h, 'layer_edit', { op: 'add' });
    const far = await failText(h, 'layer_edit', { op: 'move', layer: 0, toIndex: 7 });
    expect(far).toContain('toIndex(7)');
    expect(far).toContain('0~1');
    const empty = await failText(h, 'layer_edit', { op: 'set_props', layer: 0 });
    expect(empty).toContain('name, visible, opacity 중 하나 이상');
    const blank = await failText(h, 'layer_edit', { op: 'set_props', name: '   ' });
    expect(blank).toContain('name');
  });
});

// ─────────────────────────────────────────────────────────────
// frame_edit
// ─────────────────────────────────────────────────────────────

describe('frame_edit', () => {
  it("frame_edit {op: 'duplicate'}를 다섯 번 부르면 frames 길이 6, activeFrame 5이고 프레임 1의 celHash가 프레임 0과 같다. {op: 'set_duration', frame: 0, ms: 120} 뒤 frames[0].duration 120이다. {op: 'select', frame: 2} 뒤 activeFrame 2, {op: 'prev'} 뒤 1, {op: 'next'} 뒤 2다", async () => {
    const h = await setup();
    const t = targetOf(h);
    expect((await t.drawPixelMap({ rows: ['K.', '.W'], legend: { K: '#080808', W: '#f8f8f8', '.': null } }, { frame: 0 })).ok).toBe(true);
    const emptyHash = await t.celHash({ layer: 0, frame: 0 });
    expect(await t.getPixel(0, 0, { frame: 0 })).toBe('#080808');

    for (let i = 0; i < 5; i += 1) await ok(h, 'frame_edit', { op: 'duplicate' });
    const s1 = await t.summary();
    expect(s1.frames).toHaveLength(6);
    expect(s1.activeFrame).toBe(5);
    // 그림 1단계 + 복제 5번 = 6단계(호출 하나가 한 단계)
    expect(s1.undoDepth).toBe(6);
    expect(await t.celHash({ frame: 1 })).toBe(await t.celHash({ frame: 0 }));
    expect(await t.celHash({ frame: 1 })).toBe(emptyHash);
    expect(await t.getPixel(1, 1, { frame: 5 })).toBe('#f8f8f8');

    const dur = await ok(h, 'frame_edit', { op: 'set_duration', frame: 0, ms: 120 });
    expect(dur.frames).toEqual([
      { index: 0, duration: 120 },
      { index: 1, duration: 100 },
      { index: 2, duration: 100 },
      { index: 3, duration: 100 },
      { index: 4, duration: 100 },
      { index: 5, duration: 100 },
    ]);
    expect((await t.summary()).frames[0].duration).toBe(120);

    const sel = await ok(h, 'frame_edit', { op: 'select', frame: 2 });
    expect(sel.activeFrame).toBe(2);
    expect((await t.summary()).activeFrame).toBe(2);
    await ok(h, 'frame_edit', { op: 'prev' });
    expect((await t.summary()).activeFrame).toBe(1);
    const next = await ok(h, 'frame_edit', { op: 'next' });
    expect(next.activeFrame).toBe(2);
    expect((await t.summary()).activeFrame).toBe(2);
  });

  it("frame_edit {op: 'move', frame: 5, to: 0}은 마지막 프레임을 맨 앞으로 옮긴다. {op: 'add', frame: 0}은 프레임 1에 새 프레임을 넣고 activeFrame 1이다. {op: 'remove', frame: 9}는 isError이고 문구에 프레임 범위가 있다. {op: 'set_duration', ms: 5}는 isError다", async () => {
    const h = await setup();
    const t = targetOf(h);
    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }, { frame: 0 })).ok).toBe(true);
    for (let i = 0; i < 5; i += 1) await ok(h, 'frame_edit', { op: 'duplicate' });
    // 마지막 프레임만 다르게: 시간 200, (1,0)에 흰 점
    await ok(h, 'frame_edit', { op: 'set_duration', frame: 5, ms: 200 });
    expect((await t.drawPixelMap({ rows: ['W'], legend: { W: '#f8f8f8' }, x: 1 }, { frame: 5 })).ok).toBe(true);
    const s0 = await t.summary();
    const lastId = s0.frames[5].id;
    const lastHash = await t.celHash({ frame: 5 });

    const moved = await ok(h, 'frame_edit', { op: 'move', frame: 5, to: 0 });
    const s1 = await t.summary();
    expect(s1.frames[0].id).toBe(lastId);
    expect(s1.frames.map((f) => f.duration)).toEqual([200, 100, 100, 100, 100, 100]);
    expect(await t.celHash({ frame: 0 })).toBe(lastHash);
    expect(await t.getPixel(1, 0, { frame: 0 })).toBe('#f8f8f8');
    expect(await t.getPixel(1, 0, { frame: 5 })).toBe('#00000000');
    expect(moved.activeFrame).toBe(0);
    expect(s1.undoDepth).toBe(s0.undoDepth + 1);

    const idsBefore = new Set(s1.frames.map((f) => f.id));
    const added = await ok(h, 'frame_edit', { op: 'add', frame: 0 });
    const s2 = await t.summary();
    expect(s2.frames).toHaveLength(7);
    expect(idsBefore.has(s2.frames[1].id)).toBe(false);
    expect(s2.frames[0].id).toBe(lastId);
    expect(s2.activeFrame).toBe(1);
    expect(added.activeFrame).toBe(1);
    // 새 프레임은 비어 있고 시간은 앞 프레임과 같다
    expect(await t.colorCounts({ frame: 1 })).toEqual({});
    expect(s2.frames[1].duration).toBe(200);
    // 선택 + 추가가 실행 취소 한 단계다
    expect(s2.undoDepth).toBe(s1.undoDepth + 1);

    const removeFar = await failText(h, 'frame_edit', { op: 'remove', frame: 9 });
    expect(removeFar).toContain('0~6');
    expect(removeFar).toContain('프레임 9');

    const shortMs = await failText(h, 'frame_edit', { op: 'set_duration', ms: 5 });
    expect(shortMs.length).toBeGreaterThan(0);
    const s3 = await t.summary();
    expect(s3.frames).toEqual(s2.frames);
    expect(s3.revision).toBe(s2.revision);
  });

  it('프레임이 하나뿐일 때 remove는 마지막 프레임 문구로 실패하고, next는 성공하되 message가 있다. 지운 프레임은 실행 취소로 돌아온다', async () => {
    const h = await setup();
    const t = targetOf(h);
    const only = await failText(h, 'frame_edit', { op: 'remove' });
    expect(only).toContain('마지막');
    const next = await ok(h, 'frame_edit', { op: 'next' });
    expect(next.message).toBe('프레임이 하나뿐입니다');
    expect(next.changed).toBe(false);

    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } })).ok).toBe(true);
    await ok(h, 'frame_edit', { op: 'add' });
    const hash0 = await t.celHash({ frame: 0 });
    await ok(h, 'frame_edit', { op: 'remove', frame: 0 });
    const s1 = await t.summary();
    expect(s1.frames).toHaveLength(1);
    expect(await t.colorCounts({ frame: 0 })).toEqual({});
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect((await t.summary()).frames).toHaveLength(2);
    expect(await t.celHash({ frame: 0 })).toBe(hash0);
  });

  it('frame_edit op별 값 검사: select에 frame이 없거나, prev에 frame을 주거나, move의 to가 범위 밖이면 isError다', async () => {
    const h = await setup();
    await ok(h, 'frame_edit', { op: 'add' });
    const noFrame = await failText(h, 'frame_edit', { op: 'select' });
    expect(noFrame).toContain("op 'select'에는 frame 값이 필요하다");
    const prevFrame = await failText(h, 'frame_edit', { op: 'prev', frame: 0 });
    expect(prevFrame).toContain("op 'prev'에서는 frame 값을 받지 않는다");
    expect(prevFrame).toContain("'select'");
    const farTo = await failText(h, 'frame_edit', { op: 'move', frame: 0, to: 4 });
    expect(farTo).toContain('to(4)');
    expect(farTo).toContain('0~1');
  });
});

// ─────────────────────────────────────────────────────────────
// palette_edit
// ─────────────────────────────────────────────────────────────

describe('palette_edit', () => {
  it("palette_edit {op: 'add', color: '#123456'} 뒤 palette 길이 16이고 마지막이 '#123456'이다. {op: 'update', index: 0, color: '#000000'}, {op: 'move', index: 0, to: 2}, {op: 'remove', index: 15}가 차례로 반영된다. {op: 'set', colors: ['#080808', '#f8f8f8']} 뒤 길이 2이고 {op: 'remove', index: 5}는 isError이며 문구에 '0~1'이 있다. {op: 'add'}(color 없음)는 isError이고 문구에 'color'가 있다", async () => {
    const h = await setup();
    const t = targetOf(h);
    expect((await t.summary()).palette).toEqual([
      '#080808', '#181828', '#282838', '#f8f8f8', '#e8e8f8', '#c8c8d8', '#f8e8c8', '#f8b898',
      '#08f8f8', '#c808f8', '#b808e8', '#f8d808', '#f8f8b8', '#081818', '#182838',
    ]);

    const added = await ok(h, 'palette_edit', { op: 'add', color: '#123456' });
    const p1 = (await t.summary()).palette;
    expect(p1).toHaveLength(16);
    expect(p1[15]).toBe('#123456');
    expect(added.palette).toEqual(p1);
    expect(added.undoDepth).toBe(1);

    await ok(h, 'palette_edit', { op: 'update', index: 0, color: '#000000' });
    expect((await t.summary()).palette.slice(0, 3)).toEqual(['#000000', '#181828', '#282838']);

    await ok(h, 'palette_edit', { op: 'move', index: 0, to: 2 });
    expect((await t.summary()).palette.slice(0, 4)).toEqual(['#181828', '#282838', '#000000', '#f8f8f8']);

    const removed = await ok(h, 'palette_edit', { op: 'remove', index: 15 });
    expect(removed.palette).toEqual([
      '#181828', '#282838', '#000000', '#f8f8f8', '#e8e8f8', '#c8c8d8', '#f8e8c8', '#f8b898',
      '#08f8f8', '#c808f8', '#b808e8', '#f8d808', '#f8f8b8', '#081818', '#182838',
    ]);
    expect((await t.summary()).palette).toEqual(removed.palette);
    // 네 호출이 네 단계로 쌓였다
    expect(removed.undoDepth).toBe(4);

    await ok(h, 'palette_edit', { op: 'set', colors: ['#080808', '#f8f8f8'] });
    expect((await t.summary()).palette).toEqual(['#080808', '#f8f8f8']);

    const far = await failText(h, 'palette_edit', { op: 'remove', index: 5 });
    expect(far).toContain('0~1');
    const noColor = await failText(h, 'palette_edit', { op: 'add' });
    expect(noColor).toContain('color');
    expect((await t.summary()).palette).toEqual(['#080808', '#f8f8f8']);

    // set 한 번은 실행 취소 한 단계로 되돌아간다
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect((await t.summary()).palette).toHaveLength(15);
  });

  it('이미 있는 색을 add하면 성공하되 message가 있고 팔레트는 그대로다. 색 형식이 틀리면 isError다', async () => {
    const h = await setup();
    const t = targetOf(h);
    const dup = await ok(h, 'palette_edit', { op: 'add', color: '#080808' });
    expect(dup.message).toBe('이미 팔레트에 있는 색입니다');
    expect(dup.changed).toBe(false);
    expect((await t.summary()).palette).toHaveLength(15);
    const bad = await failText(h, 'palette_edit', { op: 'add', color: 'red' });
    expect(bad).toContain("'#rrggbb'");
    const badTo = await failText(h, 'palette_edit', { op: 'move', index: 0, to: 20 });
    expect(badTo).toContain('to(20)');
    expect(badTo).toContain('0~14');
  });
});

// ─────────────────────────────────────────────────────────────
// view_set·onion_set·preview_set
// ─────────────────────────────────────────────────────────────

describe('view_set', () => {
  it("view_set {zoom: 16} 뒤 view.zoom 16, {op: 'zoom_in'} 뒤 24, {op: 'toggle_grid'} 뒤 showGrid가 반대, {panX: 10, panY: -4} 뒤 panX 10·panY -4다. {zoom: 5}는 isError이고 문구에 '1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64'가 있다", async () => {
    const h = await setup();
    const t = targetOf(h);
    expect((await t.summary()).view).toEqual({ zoom: 8, panX: 0, panY: 0, showGrid: true });

    const z16 = await ok(h, 'view_set', { zoom: 16 });
    expect(z16.view).toEqual({ zoom: 16, panX: 0, panY: 0, showGrid: true });
    expect((await t.summary()).view.zoom).toBe(16);

    await ok(h, 'view_set', { op: 'zoom_in' });
    expect((await t.summary()).view.zoom).toBe(24);

    await ok(h, 'view_set', { op: 'toggle_grid' });
    expect((await t.summary()).view.showGrid).toBe(false);

    const pan = await ok(h, 'view_set', { panX: 10, panY: -4 });
    expect((await t.summary()).view).toEqual({ zoom: 24, panX: 10, panY: -4, showGrid: false });
    expect(pan.view).toEqual({ zoom: 24, panX: 10, panY: -4, showGrid: false });
    // 보기 변경은 문서를 바꾸지 않는다
    expect(pan.changed).toBe(false);
    expect(pan.undoDepth).toBe(0);

    const bad = await failText(h, 'view_set', { zoom: 5 });
    expect(bad).toContain('1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64');
    expect((await t.summary()).view.zoom).toBe(24);
  });

  it('view_set에 값이 없거나 zoom_in에 zoom을 함께 주면 isError다', async () => {
    const h = await setup();
    const none = await failText(h, 'view_set', {});
    expect(none).toContain('zoom, panX, panY, showGrid 중 하나 이상');
    const mixed = await failText(h, 'view_set', { op: 'zoom_in', zoom: 16 });
    expect(mixed).toContain("op 'zoom_in'에서는 zoom 값을 받지 않는다");
  });
});

describe('onion_set', () => {
  it("onion_set {enabled: true, before: 2, after: 1, opacity: 0.5} 뒤 summary.onion이 그 값이고 {op: 'toggle'} 뒤 enabled false다. {before: 4}는 isError다", async () => {
    const h = await setup();
    const t = targetOf(h);
    const set = await ok(h, 'onion_set', { enabled: true, before: 2, after: 1, opacity: 0.5 });
    expect((await t.summary()).onion).toEqual({ enabled: true, before: 2, after: 1, opacity: 0.5 });
    expect(set.onion).toEqual({ enabled: true, before: 2, after: 1, opacity: 0.5 });

    await ok(h, 'onion_set', { op: 'toggle' });
    expect((await t.summary()).onion).toEqual({ enabled: false, before: 2, after: 1, opacity: 0.5 });

    const bad = await call(h, 'onion_set', { before: 4 });
    expect(bad.isError).toBe(true);
    expect((await t.summary()).onion.before).toBe(2);

    const toggleWith = await failText(h, 'onion_set', { op: 'toggle', enabled: true });
    expect(toggleWith).toContain("op 'toggle'에서는 enabled 값을 받지 않는다");
  });
});

describe('preview_set', () => {
  it("preview_set {background: '#081818', scale: 4} 뒤 summary.preview.background '#081818', scale 4이고 {background: 'checker'} 뒤 'checker', {op: 'toggle_play'} 뒤 playing true다. {scale: 3}과 {background: 'red'}는 isError다", async () => {
    const h = await setup();
    const t = targetOf(h);
    const set = await ok(h, 'preview_set', { background: '#081818', scale: 4 });
    const p1 = (await t.summary()).preview;
    expect(p1.background).toBe('#081818');
    expect(p1.scale).toBe(4);
    expect(set.preview).toEqual({ playing: false, frame: 0, scale: 4, background: '#081818' });

    await ok(h, 'preview_set', { background: 'checker' });
    expect((await t.summary()).preview.background).toBe('checker');

    await ok(h, 'preview_set', { op: 'toggle_play' });
    expect((await t.summary()).preview.playing).toBe(true);

    const s3 = await failText(h, 'preview_set', { scale: 3 });
    expect(s3).toContain('1, 2, 4');
    const red = await failText(h, 'preview_set', { background: 'red' });
    expect(red).toContain("'checker'");
    expect(red).toContain("'red'");
    expect((await t.summary()).preview).toEqual({ playing: true, frame: 0, scale: 4, background: 'checker' });
  });
});

// ─────────────────────────────────────────────────────────────
// 실시간 대상
// ─────────────────────────────────────────────────────────────

describe('실시간 대상', () => {
  it('호환 탭이 연결되어 있으면 도구가 그 탭의 문서를 고치고 결과 target이 live이며 헤드리스 문서는 만들지 않는다', async () => {
    const engine = headlessTargetApi.createEngine();
    const h = await setup(liveBridge(engine.api));
    const r = await ok(h, 'layer_edit', { op: 'add' });
    expect(r.target).toBe('live');
    expect(engine.api.summary().layers).toHaveLength(2);
    await ok(h, 'palette_edit', { op: 'set', colors: ['#080808'] });
    expect(engine.api.summary().palette).toEqual(['#080808']);
    await ok(h, 'preview_set', { background: '#081818' });
    expect(engine.api.summary().preview.background).toBe('#081818');
    expect(h.headlessCreated()).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────
// (개정 6) 대상 변경 알림(B42): acquire 뒤의 실패도 targetSwitched를 싣는다
// ─────────────────────────────────────────────────────────────

/** 탭을 붙였다 뗄 수 있는 가짜 브리지. 붙은 동안 탭 하나(id 1)가 가장 최근에 접속한 호환 탭이다 */
interface SwitchableBridge {
  readonly bridge: BridgeServer;
  /** 탭 연결이 끊긴 것처럼 만든다. 다음 acquire는 헤드리스로 돌아간다 */
  detach(): void;
  /** 그 대상을 실시간 탭으로 붙인다 */
  attach(target: EditorTarget): void;
}

function switchableBridge(initial: EditorTarget | null): SwitchableBridge {
  let live: EditorTarget | null = initial;
  const tab: LiveTab = {
    id: 1,
    pageUrl: LIVE_URL,
    connectedAt: '2026-10-28T00:00:00.000Z',
    hookVersion: PXE_HOOK_VERSION,
    compatible: true,
  };
  return {
    bridge: {
      port: () => 5199,
      listening: () => true,
      error: () => null,
      tabs: () => (live === null ? [] : [tab]),
      target: () => live,
      onTabsChanged: () => () => undefined,
      close: async () => undefined,
    },
    detach: () => {
      live = null;
    },
    attach: (target) => {
      live = target;
    },
  };
}

/** 실시간 탭에서 한 번 성공한 뒤 탭을 떼어 다음 호출이 헤드리스로 바뀌게 한다 */
async function setupLiveThenDetached(): Promise<Harness> {
  const sw = switchableBridge(headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL));
  const h = await setup(sw.bridge);
  const first = await ok(h, 'view_set', { op: 'toggle_grid' });
  expect(first.target).toBe('live');
  expect(first.targetSwitched).toBeUndefined();
  sw.detach();
  return h;
}

/** 실패 결과가 대상 변경 알림을 싣는지 확인한다(계약 McpToolKit.fail 주석의 모양) */
function expectSwitchedFailure(r: Called, switchedPart: string, messagePart: string): void {
  expect(r.isError, r.text).toBe(true);
  expect(r.body.ok).toBe(false);
  expect(typeof r.body.targetSwitched).toBe('string');
  const switched = String(r.body.targetSwitched);
  expect(switched).toContain(switchedPart);
  expect(r.text.startsWith(`대상이 바뀌었다: ${switched}\n이번 호출은 실패했다: `), r.text).toBe(true);
  expect(r.text).toContain(messagePart);
  expect(r.body.error).toBe(r.text);
}

describe('대상 변경 알림(B42)', () => {
  const FIRST_CALLS: readonly (readonly [McpToolName, Record<string, unknown>, string])[] = [
    ['layer_edit', { op: 'select', layer: 7 }, '레이어 7이 없다'],
    ['frame_edit', { op: 'select', frame: 7 }, '프레임 7이 없다'],
    ['palette_edit', { op: 'remove', index: 200 }, 'index(200)가 범위 밖이다. 팔레트 인덱스는 0~14'],
  ];
  for (const [tool, args, messagePart] of FIRST_CALLS) {
    it(`가짜 브리지로 실시간 → 헤드리스로 바뀐 첫 호출이 ${tool} ${JSON.stringify(args)}이면 isError이고 structuredContent.targetSwitched가 문자열이다`, async () => {
      const h = await setupLiveThenDetached();
      const r = await call(h, tool, args);
      // 탭이 끊겨 헤드리스로 돌아왔다는 router 문구
      expectSwitchedFailure(r, '헤드리스', messagePart);
      // 알림은 바뀐 뒤 첫 호출에만 온다. 다음 호출은 헤드리스에서 그냥 성공한다
      const next = await ok(h, 'view_set', { op: 'toggle_grid' });
      expect(next.target).toBe('headless');
      expect(next.targetSwitched).toBeUndefined();
    });
  }

  it('acquire 전 입력 검사(op별 값)에서 실패한 호출은 targetSwitched 없이 실패하고 대상도 고르지 않아, 알림은 다음 호출이 받는다', async () => {
    const h = await setupLiveThenDetached();
    const early = await call(h, 'layer_edit', { op: 'add', name: 'x' });
    expect(early.isError).toBe(true);
    expect(early.text).toContain("op 'add'에서는 name 값을 받지 않는다");
    expect(early.body.targetSwitched).toBeUndefined();
    // acquire를 부르지 않았으므로 헤드리스 대상도 아직 만들지 않았다
    expect(h.headlessCreated()).toBe(0);

    const late = await call(h, 'layer_edit', { op: 'select', layer: 7 });
    expectSwitchedFailure(late, '헤드리스', '레이어 7이 없다');
    expect(h.headlessCreated()).toBe(1);
  });

  it('바뀐 첫 호출의 액션이 ok=false로 끝나도(마지막 레이어·프레임 지우기) targetSwitched가 실린다', async () => {
    const h1 = await setupLiveThenDetached();
    expectSwitchedFailure(await call(h1, 'layer_edit', { op: 'remove' }), '헤드리스', '마지막');
    const h2 = await setupLiveThenDetached();
    expectSwitchedFailure(await call(h2, 'frame_edit', { op: 'remove' }), '헤드리스', '마지막');
  });

  const VALID_CALLS: readonly (readonly [McpToolName, Record<string, unknown>])[] = [
    ['layer_edit', { op: 'add' }],
    ['frame_edit', { op: 'add' }],
    ['palette_edit', { op: 'add', color: '#123456' }],
    ['view_set', { op: 'toggle_grid' }],
    ['onion_set', { op: 'toggle' }],
    ['preview_set', { op: 'toggle_play' }],
  ];
  const NO_REPLY = '탭이 응답하지 않았다(시험)';
  for (const [tool, args] of VALID_CALLS) {
    it(`헤드리스 → 실시간으로 바뀐 첫 호출에서 탭이 응답하지 않으면(summary 거부) ${tool}도 isError이고 targetSwitched에 탭 주소가 있다`, async () => {
      const sw = switchableBridge(null);
      const h = await setup(sw.bridge);
      const first = await ok(h, 'view_set', { op: 'toggle_grid' });
      expect(first.target).toBe('headless');
      const engine = headlessTargetApi.createEngine();
      const base = headlessTargetApi.toTarget(engine.api, 'live', LIVE_URL);
      const broken: EditorTarget = { ...base, summary: () => Promise.reject(new Error(NO_REPLY)) };
      sw.attach(broken);
      const revision = engine.api.summary().revision;

      const r = await call(h, tool, args);
      expectSwitchedFailure(r, LIVE_URL, `이번 호출은 실패했다: ${NO_REPLY}`);
      // 탭 문서는 바뀌지 않았다
      expect(engine.api.summary().revision).toBe(revision);
    });
  }

  it('헤드리스 → 실시간으로 바뀐 첫 호출에서 훅 run이 Error를 던지면 palette_edit set·preview_set도 isError이고 targetSwitched가 실린다', async () => {
    const BOOM = '훅이 던진 오류(시험)';
    for (const [tool, args] of [
      ['palette_edit', { op: 'set', colors: ['#080808', '#080808'] }],
      ['preview_set', { background: '#081818' }],
    ] as const) {
      const sw = switchableBridge(null);
      const h = await setup(sw.bridge);
      expect((await ok(h, 'onion_set', { op: 'toggle' })).target).toBe('headless');
      const base = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
      sw.attach({ ...base, run: () => Promise.reject(new Error(BOOM)) });
      expectSwitchedFailure(await call(h, tool, args), LIVE_URL, `이번 호출은 실패했다: ${BOOM}`);
    }
  });

  it('src/mcp/tools-struct.ts의 처리 함수 6개가 모두 kit.afterAcquire(acq, …)를 쓰고, router.acquire 뒤의 kit.fail 호출은 모두 acq를 넘긴다(파일 검색)', () => {
    const src = readFileSync(path.join(PROJECT_ROOT, 'src', 'mcp', 'tools-struct.ts'), 'utf8');
    const bodies = src.split(/\nfunction register/).slice(1);
    let handlers = 0;
    let failsAfter = 0;
    for (const body of bodies) {
      const at = body.indexOf('router.acquire(');
      if (at < 0) continue;
      handlers += 1;
      const tail = body.slice(at);
      expect(tail).toMatch(/^router\.acquire\('[a-z_]+'\);\n\s+return kit\.afterAcquire\(acq, async \(\) => \{/);
      const fails = tail.match(/kit\.fail\(/g) ?? [];
      const withAcq = tail.match(/kit\.fail\([^;]*?,\s*acq\);/g) ?? [];
      expect(withAcq.length, body.slice(0, 40)).toBe(fails.length);
      failsAfter += fails.length;
    }
    expect(handlers).toBe(6);
    // 검색이 실제로 acquire 뒤 실패 경로를 읽는지 확인한다(도구 6개의 run 실패 + 범위 검사들)
    expect(failsAfter).toBeGreaterThanOrEqual(12);
  });
});

// ─────────────────────────────────────────────────────────────
// (개정 6) 팔레트 중복 색 규칙(결정 D66)
// ─────────────────────────────────────────────────────────────

describe('palette_edit 중복 색(D66)', () => {
  it("palette_edit {op: 'set', colors: ['#080808', '#080808', '#ff0000']} 결과가 changed true, palette ['#080808', '#ff0000'], skippedDuplicates 1이다. 중복이 없으면 skippedDuplicates 0이다", async () => {
    const h = await setup();
    const t = targetOf(h);
    const dup = await ok(h, 'palette_edit', { op: 'set', colors: ['#080808', '#080808', '#ff0000'] });
    expect(dup.changed).toBe(true);
    expect(dup.palette).toEqual(['#080808', '#ff0000']);
    expect(dup.skippedDuplicates).toBe(1);
    expect(dup.undoDepth).toBe(1);
    expect((await t.summary()).palette).toEqual(['#080808', '#ff0000']);

    const clean = await ok(h, 'palette_edit', { op: 'set', colors: ['#f8f8f8', '#08f8f8', '#c808f8'] });
    expect(clean.changed).toBe(true);
    expect(clean.palette).toEqual(['#f8f8f8', '#08f8f8', '#c808f8']);
    expect(clean.skippedDuplicates).toBe(0);

    // 문자열이 달라도 RGBA가 같으면 같은 색이고, 알파가 다르면 다른 색이다. 투명 두 색도 RGB가 다르면 따로 남는다
    const mixed = await ok(h, 'palette_edit', {
      op: 'set',
      colors: ['#080808', '#080808FF', '#08080880', '#080808', '#00000000', '#ff000000', '#00000000'],
    });
    expect(mixed.palette).toEqual(['#080808', '#08080880', '#00000000', '#ff000000']);
    expect(mixed.skippedDuplicates).toBe(3);

    // 모두 같은 색이면 한 칸만 남는다
    const single = await ok(h, 'palette_edit', { op: 'set', colors: ['#c808f8', '#c808f8'] });
    expect(single.palette).toEqual(['#c808f8']);
    expect(single.skippedDuplicates).toBe(1);

    // set 하나가 실행 취소 한 단계다: 네 번 되돌리면 기본 팔레트 15색
    for (let i = 0; i < 4; i += 1) expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect((await t.summary()).palette).toEqual([
      '#080808', '#181828', '#282838', '#f8f8f8', '#e8e8f8', '#c8c8d8', '#f8e8c8', '#f8b898',
      '#08f8f8', '#c808f8', '#b808e8', '#f8d808', '#f8f8b8', '#081818', '#182838',
    ]);

    // set이 아닌 op 결과에는 skippedDuplicates가 없다
    const added = await ok(h, 'palette_edit', { op: 'add', color: '#123456' });
    expect(added.skippedDuplicates).toBeUndefined();
  });

  it("팔레트 ['#080808', '#ff0000']에서 palette_edit {op: 'update', index: 1, color: '#080808'}은 isError false, changed false, palette가 그대로이고 message에 '0번'이 있다. {op: 'update', index: 1, color: '#00ff00'}은 지금처럼 바뀐다", async () => {
    const h = await setup();
    const t = targetOf(h);
    await ok(h, 'palette_edit', { op: 'set', colors: ['#080808', '#ff0000'] });
    const s0 = await t.summary();
    expect(s0.palette).toEqual(['#080808', '#ff0000']);

    const refused = await call(h, 'palette_edit', { op: 'update', index: 1, color: '#080808' });
    expect(refused.isError).toBe(false);
    expect(refused.body.ok).toBe(true);
    expect(refused.body.changed).toBe(false);
    expect(refused.body.palette).toEqual(['#080808', '#ff0000']);
    expect(String(refused.body.message)).toContain('0번');
    expect(refused.body.message).toBe('이미 팔레트 0번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)');
    const s1 = await t.summary();
    expect(s1.palette).toEqual(['#080808', '#ff0000']);
    expect(s1.revision).toBe(s0.revision);
    expect(s1.undoDepth).toBe(s0.undoDepth);

    // 대문자·알파 ff를 붙여도 같은 RGBA라 같은 방식으로 거절한다
    const sameRgba = await ok(h, 'palette_edit', { op: 'update', index: 1, color: '#080808FF' });
    expect(sameRgba.changed).toBe(false);
    expect(sameRgba.message).toBe('이미 팔레트 0번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)');

    const changed = await ok(h, 'palette_edit', { op: 'update', index: 1, color: '#00ff00' });
    expect(changed.changed).toBe(true);
    expect(changed.palette).toEqual(['#080808', '#00ff00']);
    expect(changed.undoDepth).toBe(s0.undoDepth + 1);
    expect((await t.summary()).palette).toEqual(['#080808', '#00ff00']);

    // 같은 칸에 같은 색은 지금처럼 액션 결과대로다(오류 아님, 바뀐 것 없음)
    const same = await ok(h, 'palette_edit', { op: 'update', index: 1, color: '#00ff00' });
    expect(same.changed).toBe(false);
    expect(same.message).toBe('바뀐 것이 없습니다');
    expect(same.palette).toEqual(['#080808', '#00ff00']);

    // 바꾼 update 한 번은 실행 취소 한 단계다
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect((await t.summary()).palette).toEqual(['#080808', '#ff0000']);
  });

  it('팔레트에 이미 같은 색이 두 칸 있으면(액션으로 직접 넣음) 그 색으로 update할 때 다른 칸 중 첫 칸 번호를 알린다. 팔레트 한 칸 문서에서 index 0을 다른 색으로 바꿀 수 있다', async () => {
    const h = await setup();
    const t = targetOf(h);
    const k = { r: 8, g: 8, b: 8, a: 255 };
    const w = { r: 248, g: 248, b: 248, a: 255 };
    expect((await t.run({ type: 'palette.set', colors: [w, k, k] })).ok).toBe(true);
    expect((await t.summary()).palette).toEqual(['#f8f8f8', '#080808', '#080808']);
    const r = await ok(h, 'palette_edit', { op: 'update', index: 2, color: '#080808' });
    expect(r.changed).toBe(false);
    expect(r.message).toBe('이미 팔레트 1번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)');
    const r0 = await ok(h, 'palette_edit', { op: 'update', index: 0, color: '#080808' });
    expect(r0.message).toBe('이미 팔레트 1번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)');
    expect((await t.summary()).palette).toEqual(['#f8f8f8', '#080808', '#080808']);

    await ok(h, 'palette_edit', { op: 'set', colors: ['#080808'] });
    const one = await ok(h, 'palette_edit', { op: 'update', index: 0, color: '#c808f8' });
    expect(one.changed).toBe(true);
    expect(one.palette).toEqual(['#c808f8']);
  });

  it("palette_edit 도구 설명에 'set은 중복 색을 한 번만 넣는다'가 있다", async () => {
    const h = await setup();
    const { tools } = await h.client.listTools();
    const palette = tools.find((tool) => tool.name === 'palette_edit');
    expect(palette?.description ?? '').toContain('set은 중복 색을 한 번만 넣는다');
  });

  it('(브라우저 기준 중 화면 없이 검사하는 부분) 실시간 탭에서 palette_edit set이 중복 색을 빼고 skippedDuplicates 1을 돌려준다', async () => {
    const engine = headlessTargetApi.createEngine();
    const h = await setup(liveBridge(engine.api));
    const r = await ok(h, 'palette_edit', { op: 'set', colors: ['#080808', '#080808', '#c808f8'] });
    expect(r.target).toBe('live');
    expect(r.palette).toEqual(['#080808', '#c808f8']);
    expect(r.skippedDuplicates).toBe(1);
    expect(engine.api.summary().palette).toEqual(['#080808', '#c808f8']);
    expect(h.headlessCreated()).toBe(0);
  });
});
