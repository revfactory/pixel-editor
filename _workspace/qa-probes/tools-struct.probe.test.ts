// QA 확인용 테스트(tools-struct 1회차). 소스는 고치지 않는다.
// 구현 담당 테스트가 다루지 않은 경로를 확인한다:
//  - frame_edit add·duplicate에 활성 프레임과 다른 frame을 줄 때(먼저 frame.select) 위치·활성 프레임·실행 취소 한 단계
//  - 범위 밖 frame으로 add를 부를 때 선택이 먼저 바뀌지 않는지
//  - 레이어 인덱스 → id 변환(가운데 레이어 삭제, 비활성 레이어 속성 변경)
//  - 실패 호출의 상태 불변, 성공 결과의 공통 필드
//  - 인자를 JSON으로 왕복시키는 가짜 실시간 대상(브리지처럼 undefined 필드가 빠진다)에서 같은 결과
//  - 도구 정의 크기·설명 길이·정수 범위(무한 범위 없음)
// 기대값은 직접 적는다(구현과 같은 계산으로 만들지 않는다).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import type { PxeDebugApi } from '../../src/debug/types';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { structTools } from '../../src/mcp/tools-struct';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolName, TargetRouter } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');

interface H {
  client: Client;
  router: TargetRouter;
}
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const f = cleanups.pop();
    if (f) await f();
  }
});

async function setup(bridge: BridgeServer | null = null): Promise<H> {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(path.join(TMP, 'qa-tools-struct-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const files = mcpFilesApi.create(dir);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  structTools.register(server, { router, files, kit: toolKit });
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

function tgt(h: H): EditorTarget {
  return h.router.acquire('editor_status').target;
}

async function call(h: H, name: McpToolName, args: Record<string, unknown>) {
  const r = await h.client.callTool({ name, arguments: args });
  const c = Array.isArray(r.content) ? r.content : [];
  const first = c[0] as { text?: string } | undefined;
  return {
    isError: r.isError === true,
    text: typeof first?.text === 'string' ? first.text : '',
    body: (r.structuredContent ?? {}) as Record<string, unknown>,
  };
}

/** 인자를 JSON으로 왕복시켜 브리지처럼 undefined 필드를 없애는 가짜 실시간 대상 */
function jsonLiveBridge(api: PxeDebugApi): BridgeServer {
  const base = headlessTargetApi.toTarget(api, 'live', 'http://localhost:5180/');
  // toTarget 결과는 freeze되어 Proxy로 바꿀 수 없으므로 같은 키를 가진 일반 객체를 만든다
  const out: Record<string, unknown> = {};
  for (const [prop, v] of Object.entries(base)) {
    if (typeof v !== 'function') {
      out[prop] = v;
      continue;
    }
    out[prop] = (...args: unknown[]) => {
      // 서버는 뒤쪽 undefined 인자를 자르고 JSON으로 보낸다. 결과도 JSON으로 온다
      let n = args.length;
      while (n > 0 && args[n - 1] === undefined) n -= 1;
      const sent = JSON.parse(JSON.stringify(args.slice(0, n))) as unknown[];
      return (v as (...a: unknown[]) => Promise<unknown>)(...sent).then((res) => JSON.parse(JSON.stringify(res ?? null)));
    };
  }
  const wrapped = out as unknown as EditorTarget;
  const tab: LiveTab = { id: 1, pageUrl: 'http://localhost:5180/', connectedAt: '2026-10-28T00:00:00.000Z', hookVersion: PXE_HOOK_VERSION, compatible: true };
  return {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => [tab],
    target: () => wrapped,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
}

describe('도구 정의 측정', () => {
  it('크기·설명 길이·정수 범위', async () => {
    const h = await setup();
    const { tools } = await h.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const descLens = tools.map((t) => [t.name, (t.description ?? '').length] as const);
    const paramLens: [string, number][] = [];
    const unbounded: string[] = [];
    for (const t of tools) {
      for (const [k, s] of Object.entries(t.inputSchema.properties ?? {})) {
        const sch = s as Record<string, unknown>;
        paramLens.push([`${t.name}.${k}`, String(sch.description ?? '').length]);
        for (const key of ['minimum', 'maximum']) {
          const v = sch[key];
          if (typeof v === 'number' && Math.abs(v) > 1e6) unbounded.push(`${t.name}.${k}.${key}=${v}`);
        }
        if (sch.type === 'integer' && (sch.minimum === undefined || sch.maximum === undefined)) unbounded.push(`${t.name}.${k} 범위 없음`);
      }
    }
    // 측정값을 출력해 판정 근거로 남긴다
    console.error('QA size', size, 'budget', MCP_TOOL_JSON_BUDGET.struct);
    console.error('QA desc', JSON.stringify(descLens));
    console.error('QA desc avg', descLens.reduce((a, [, n]) => a + n, 0) / descLens.length);
    console.error('QA param', JSON.stringify(paramLens));
    console.error('QA required', JSON.stringify(tools.map((t) => [t.name, t.inputSchema.required ?? []])));
    expect(size).toBeLessThanOrEqual(9100);
    expect(unbounded).toEqual([]);
  });
});

describe('frame_edit 선택 후 추가', () => {
  it('활성 프레임 3에서 {op:add, frame:0}은 인덱스 1에 빈 프레임을 넣고 activeFrame 1, 실행 취소 한 번이면 원래 4프레임', async () => {
    const h = await setup();
    const t = tgt(h);
    // 프레임 0에 (0,0) 검정
    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }, { frame: 0 })).ok).toBe(true);
    for (let i = 0; i < 3; i += 1) expect((await call(h, 'frame_edit', { op: 'add' })).isError).toBe(false);
    // 프레임마다 시간을 다르게 둔다: 0→100(기본), 1→110, 2→120, 3→130
    await call(h, 'frame_edit', { op: 'set_duration', frame: 1, ms: 110 });
    await call(h, 'frame_edit', { op: 'set_duration', frame: 2, ms: 120 });
    await call(h, 'frame_edit', { op: 'set_duration', frame: 3, ms: 130 });
    const s0 = await t.summary();
    expect(s0.activeFrame).toBe(3);
    const ids0 = s0.frames.map((f) => f.id);

    const r = await call(h, 'frame_edit', { op: 'add', frame: 0 });
    expect(r.isError, r.text).toBe(false);
    const s1 = await t.summary();
    expect(s1.frames).toHaveLength(5);
    expect(s1.frames[0].id).toBe(ids0[0]);
    expect(s1.frames[2].id).toBe(ids0[1]);
    expect(ids0.includes(s1.frames[1].id)).toBe(false);
    expect(s1.activeFrame).toBe(1);
    expect(r.body.activeFrame).toBe(1);
    // 새 프레임 시간은 프레임 0과 같다(100), 비어 있다
    expect(s1.frames[1].duration).toBe(100);
    expect(await t.colorCounts({ frame: 1 })).toEqual({});
    expect(s1.undoDepth).toBe(s0.undoDepth + 1);
    expect(r.body.undoDepth).toBe(s0.undoDepth + 1);

    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    const s2 = await t.summary();
    expect(s2.frames.map((f) => f.id)).toEqual(ids0);
  });

  it('활성 프레임 3에서 {op:duplicate, frame:1}은 프레임 1 복제를 인덱스 2에 넣는다', async () => {
    const h = await setup();
    const t = tgt(h);
    for (let i = 0; i < 3; i += 1) await call(h, 'frame_edit', { op: 'add' });
    // 프레임 1에만 흰 점 (2,3)
    expect((await t.drawPixelMap({ rows: ['W'], legend: { W: '#f8f8f8' }, x: 2, y: 3 }, { frame: 1 })).ok).toBe(true);
    await call(h, 'frame_edit', { op: 'select', frame: 3 });
    const h1 = await t.celHash({ frame: 1 });
    const r = await call(h, 'frame_edit', { op: 'duplicate', frame: 1 });
    expect(r.isError, r.text).toBe(false);
    const s = await t.summary();
    expect(s.frames).toHaveLength(5);
    expect(s.activeFrame).toBe(2);
    expect(await t.celHash({ frame: 2 })).toBe(h1);
    expect(await t.getPixel(2, 3, { frame: 2 })).toBe('#f8f8f8');
    expect(await t.getPixel(2, 3, { frame: 4 })).toBe('#00000000');
  });

  it('범위 밖 frame으로 add를 부르면 isError이고 활성 프레임·프레임 수가 그대로다', async () => {
    const h = await setup();
    const t = tgt(h);
    await call(h, 'frame_edit', { op: 'add' });
    const s0 = await t.summary();
    const r = await call(h, 'frame_edit', { op: 'add', frame: 9 });
    expect(r.isError).toBe(true);
    console.error('QA add frame 9:', r.text);
    const s1 = await t.summary();
    expect(s1.frames).toEqual(s0.frames);
    expect(s1.activeFrame).toBe(s0.activeFrame);
  });

  it('{op:move, to:0}에 frame을 생략하면 활성 프레임을 옮긴다', async () => {
    const h = await setup();
    const t = tgt(h);
    for (let i = 0; i < 2; i += 1) await call(h, 'frame_edit', { op: 'add' });
    const ids = (await t.summary()).frames.map((f) => f.id);
    const r = await call(h, 'frame_edit', { op: 'move', to: 0 });
    expect(r.isError, r.text).toBe(false);
    const s = await t.summary();
    expect(s.frames.map((f) => f.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect(s.activeFrame).toBe(0);
  });
});

describe('layer_edit 인덱스 → id', () => {
  it('레이어 3개에서 {op:remove, layer:1}은 가운데 레이어를 지우고 활성 레이어(2)는 그대로 남는다', async () => {
    const h = await setup();
    const t = tgt(h);
    await call(h, 'layer_edit', { op: 'add' });
    await call(h, 'layer_edit', { op: 'add' });
    const s0 = await t.summary();
    expect(s0.layers.map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
    expect(s0.activeLayerIndex).toBe(2);
    const r = await call(h, 'layer_edit', { op: 'remove', layer: 1 });
    expect(r.isError, r.text).toBe(false);
    const s1 = await t.summary();
    expect(s1.layers.map((l) => l.id)).toEqual(['l1', 'l3']);
    expect(s1.activeLayerId).toBe('l3');
  });

  it('활성이 1일 때 {op:set_props, layer:0, opacity:0.25}는 레이어 0만 바꾼다', async () => {
    const h = await setup();
    const t = tgt(h);
    await call(h, 'layer_edit', { op: 'add' });
    const r = await call(h, 'layer_edit', { op: 'set_props', layer: 0, opacity: 0.25 });
    expect(r.isError, r.text).toBe(false);
    const s = await t.summary();
    expect(s.layers[0].opacity).toBe(0.25);
    expect(s.layers[1].opacity).toBe(1);
    expect(s.activeLayerIndex).toBe(1);
    expect(r.body.layers).toEqual([
      { index: 0, id: 'l1', name: '레이어 1', visible: true, opacity: 0.25 },
      { index: 1, id: 'l2', name: '레이어 2', visible: true, opacity: 1 },
    ]);
  });

  it('{op:move, layer:0, toIndex:2}는 맨 아래 레이어를 맨 위로 옮긴다', async () => {
    const h = await setup();
    const t = tgt(h);
    await call(h, 'layer_edit', { op: 'add' });
    await call(h, 'layer_edit', { op: 'add' });
    const r = await call(h, 'layer_edit', { op: 'move', layer: 0, toIndex: 2 });
    expect(r.isError, r.text).toBe(false);
    expect((await t.summary()).layers.map((l) => l.id)).toEqual(['l2', 'l3', 'l1']);
  });

  it('이미 활성인 레이어 select는 성공이고 changed false', async () => {
    const h = await setup();
    const r = await call(h, 'layer_edit', { op: 'select', layer: 0 });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.changed).toBe(false);
    console.error('QA select same message:', JSON.stringify(r.body.message));
  });
});

describe('결과 공통 필드와 실패 시 불변', () => {
  it('바꾸는 도구 결과에 ok·target·changed·revision·undoDepth·redoDepth·dirty·notice가 있다', async () => {
    const h = await setup();
    const cases: [McpToolName, Record<string, unknown>, string][] = [
      ['layer_edit', { op: 'add' }, 'layers'],
      ['frame_edit', { op: 'add' }, 'frames'],
      ['palette_edit', { op: 'add', color: '#102030' }, 'palette'],
      ['view_set', { zoom: 4 }, 'view'],
      ['onion_set', { enabled: true }, 'onion'],
      ['preview_set', { playing: true }, 'preview'],
    ];
    for (const [name, args, key] of cases) {
      const r = await call(h, name, args);
      expect(r.isError, `${name} ${r.text}`).toBe(false);
      for (const k of ['ok', 'target', 'changed', 'revision', 'undoDepth', 'redoDepth', 'dirty', 'notice', key]) {
        expect(Object.keys(r.body), `${name}.${k}`).toContain(k);
      }
      // content text와 structuredContent가 같은 객체다
      expect(JSON.parse(r.text)).toEqual(r.body);
    }
  });

  it('onion_set {enabled:true}만 주면 나머지 값은 그대로다(기본 before·after·opacity 유지)', async () => {
    const h = await setup();
    const t = tgt(h);
    const before = (await t.summary()).onion;
    await call(h, 'onion_set', { enabled: true });
    const after = (await t.summary()).onion;
    expect(after).toEqual({ ...before, enabled: true });
  });

  it('빈 입력·op와 맞지 않는 값은 isError이고 revision·상태가 그대로다', async () => {
    const h = await setup();
    const t = tgt(h);
    const s0 = await t.summary();
    const bad: [McpToolName, Record<string, unknown>][] = [
      ['onion_set', {}],
      ['preview_set', {}],
      ['preview_set', { op: 'toggle_play', playing: true }],
      ['preview_set', { background: '#08181' }],
      ['preview_set', { background: '#081818', scale: 3 }],
      ['palette_edit', { op: 'set' }],
      ['palette_edit', { op: 'remove', index: 0, color: '#000000' }],
      ['palette_edit', { op: 'update', index: 15, color: '#000000' }],
      ['layer_edit', { op: 'remove', layer: 3 }],
      ['layer_edit', { op: 'add', layer: 0 }],
      ['frame_edit', { op: 'set_duration', frame: 2, ms: 100 }],
      ['view_set', { op: 'toggle_grid', showGrid: true }],
    ];
    for (const [name, args] of bad) {
      const r = await call(h, name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(true);
      console.error(`QA ${name} ${JSON.stringify(args)} → ${r.text}`);
    }
    const s1 = await t.summary();
    expect(s1.revision).toBe(s0.revision);
    expect(s1.preview).toEqual(s0.preview);
    expect(s1.onion).toEqual(s0.onion);
    expect(s1.view).toEqual(s0.view);
    expect(s1.palette).toEqual(s0.palette);
  });

  it('preview_set background #rrggbbaa(불투명)와 zoom_out 끝 단계 message', async () => {
    const h = await setup();
    const t = tgt(h);
    const r = await call(h, 'preview_set', { background: '#081818ff' });
    expect(r.isError, r.text).toBe(false);
    console.error('QA bg 8 digit → summary', (await t.summary()).preview.background);
    await call(h, 'view_set', { zoom: 1 });
    const z = await call(h, 'view_set', { op: 'zoom_out' });
    expect(z.isError).toBe(false);
    expect(z.body.message).toBe('가장 작은 배율입니다');
    expect(z.body.changed).toBe(false);
  });
});

describe('JSON 왕복 가짜 실시간 대상', () => {
  it('struct 도구가 JSON으로 인자를 받는 대상에서도 같은 결과를 낸다', async () => {
    const engine = headlessTargetApi.createEngine();
    const h = await setup(jsonLiveBridge(engine.api));
    const steps: [McpToolName, Record<string, unknown>][] = [
      ['layer_edit', { op: 'add' }],
      ['layer_edit', { op: 'set_props', layer: 0, name: '외곽', visible: false }],
      ['layer_edit', { op: 'move', layer: 0, toIndex: 1 }],
      ['frame_edit', { op: 'add' }],
      ['frame_edit', { op: 'add' }],
      ['frame_edit', { op: 'duplicate', frame: 0 }],
      ['frame_edit', { op: 'set_duration', ms: 80 }],
      ['frame_edit', { op: 'remove', frame: 3 }],
      ['palette_edit', { op: 'set', colors: ['#080808', '#08f8f8'] }],
      ['palette_edit', { op: 'move', index: 1, to: 0 }],
      ['view_set', { zoom: 12, showGrid: false }],
      ['onion_set', { enabled: true, before: 1 }],
      ['preview_set', { background: '#081818', scale: 2 }],
    ];
    for (const [name, args] of steps) {
      const r = await call(h, name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
      expect(r.body.target).toBe('live');
    }
    const s = engine.api.summary();
    expect(s.layers.map((l) => [l.id, l.name, l.visible])).toEqual([
      ['l2', '레이어 2', true],
      ['l1', '외곽', false],
    ]);
    // add→[0,1]active1, add→[0,1,2]active2, duplicate frame0 → 복제를 1에 넣고 active1, set_duration 활성(1)=80, remove 3
    expect(s.frames).toHaveLength(3);
    expect(s.activeFrame).toBe(1);
    expect(s.frames[1].duration).toBe(80);
    expect(s.palette).toEqual(['#08f8f8', '#080808']);
    expect(s.view).toEqual({ zoom: 12, panX: 0, panY: 0, showGrid: false });
    expect(s.onion.enabled).toBe(true);
    expect(s.onion.before).toBe(1);
    expect(s.preview.background).toBe('#081818');
    expect(s.preview.scale).toBe(2);
  });
});
