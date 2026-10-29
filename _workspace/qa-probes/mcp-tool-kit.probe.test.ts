// qa-inspector 확인용 테스트(mcp-tool-kit 1회차). 구현 담당 테스트와 따로 수용 기준을 다시 검사한다.
// 기대값은 수용 기준 문장에서 직접 옮겼고 구현 코드의 상수나 계산을 쓰지 않는다.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { DebugSummary } from '../../src/debug/types';
import { toolKit } from '../../src/mcp/tool-kit';
import type { EditorTarget, TargetAcquired } from '../../src/mcp/types';

function summary(over: Partial<DebugSummary>): DebugSummary {
  const base: DebugSummary = {
    name: 'p',
    width: 32,
    height: 32,
    layers: [{ id: 'a', name: 'A', visible: true, opacity: 1 }],
    frames: [{ id: 'f0', duration: 100 }],
    activeLayerId: 'a',
    activeLayerIndex: 0,
    activeFrame: 0,
    tool: 'pen',
    toolOptions: { brushSize: 1, pixelPerfect: false, fillMode: 'contiguous', shapeFilled: false, symmetry: false, symmetryAxis2: null },
    primary: '#000000',
    secondary: '#ffffff',
    palette: [],
    selection: null,
    view: { zoom: 8, panX: 0, panY: 0, showGrid: true },
    onion: { enabled: false, before: 1, after: 1, opacity: 0.3 },
    effects: { outline: { placement: 'outside', neighbors: 4, color: '#000000' }, replace: { from: '#000000', to: '#ffffff' }, scope: 'cel' },
    preview: { playing: false, frame: 0, scale: 2, background: 'checker' },
    undoDepth: 0,
    redoDepth: 0,
    dirty: false,
    revision: 0,
    notice: null,
    hover: null,
  };
  return { ...base, ...over };
}

const no = async (): Promise<never> => {
  throw new Error('unused');
};

function target(after: DebugSummary): EditorTarget {
  return {
    kind: 'headless',
    label: 'probe',
    summary: async () => after,
    getPixel: no, getCompositePixel: no, celHash: no, celCopy: no, alphaStats: no, colorCounts: no, run: no, stroke: no,
    exportPng: no, exportSheet: no, savePalette: no, loadPalette: no, saveProject: no, loadProject: no,
    drawPixelMap: no, readPixelMap: no, previewImage: no,
  };
}

const acq = (switched: string | null): TargetAcquired => ({ target: target(summary({})), switched });

describe('probe: 기준 1 색 스키마', () => {
  const c = toolKit.schemas.color('색');
  it('받는 값과 거부 값, 거부 문구', () => {
    for (const good of ['#08f8f8', '#08F8F8', '#08f8f880']) expect(c.safeParse(good).success, good).toBe(true);
    for (const bad of ['red', '#fff', '#12345', ' #08f8f8', '08f8f8']) {
      const r = c.safeParse(bad);
      expect(r.success, bad).toBe(false);
      const msg = r.error?.issues.map((i) => i.message).join('|') ?? '';
      expect(msg, bad).toContain("'#rrggbb'");
      expect(msg, bad).toContain("'#08f8f8'");
    }
  });
});

describe('probe: 기준 2 JSON 스키마·listTools 설명', () => {
  it('layer 0~255, frame max 9999, 설명 있음', () => {
    const l = z.toJSONSchema(toolKit.schemas.layer()) as Record<string, unknown>;
    expect(l.minimum).toBe(0);
    expect(l.maximum).toBe(255);
    expect(typeof l.description).toBe('string');
    const f = z.toJSONSchema(toolKit.schemas.frame()) as Record<string, unknown>;
    expect(f.maximum).toBe(9999);
    expect(f.minimum).toBe(0);
  });

  it('스키마 조각만 쓴 도구 두 개(조각 일부, 조각 전부)의 listTools properties에 description이 모두 있다', async () => {
    const server = new McpServer({ name: 'probe', version: '0' });
    server.registerTool('p_all', {
      description: 'x',
      inputSchema: {
        fill: toolKit.schemas.color('채울 색'),
        outline: toolKit.schemas.color('외곽선 색'),
        layer: toolKit.schemas.layer(),
        frame: toolKit.schemas.frame(),
        out: toolKit.schemas.path('출력 경로'),
        overwrite: toolKit.schemas.overwrite(),
      },
    }, toolKit.guard(async () => toolKit.ok(null)));
    server.registerTool('p_two', {
      description: 'y',
      inputSchema: { layer: toolKit.schemas.layer(), frame: toolKit.schemas.frame() },
    }, toolKit.guard(async () => toolKit.ok(null)));
    const [s, cl] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: 'c', version: '0' });
    await client.connect(cl);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['p_all', 'p_two']);
      for (const t of tools) {
        const props = Object.entries(t.inputSchema.properties ?? {});
        expect(props.length).toBeGreaterThan(0);
        for (const [k, v] of props) {
          const d = (v as { description?: unknown }).description;
          expect(typeof d === 'string' && d.length > 0, `${t.name}.${k}`).toBe(true);
        }
      }
      // 범위 밖 레이어는 SDK 입력 검사에서 isError가 되고 서버는 계속 응답한다
      const r = await client.callTool({ name: 'p_two', arguments: { layer: 256 } });
      expect(r.isError).toBe(true);
      const r2 = await client.callTool({ name: 'p_two', arguments: {} });
      expect(r2.isError).toBeFalsy();
    } finally {
      await client.close();
    }
  });
});

describe('probe: 기준 3·4 결과 형식', () => {
  it('ok 본문과 텍스트 일치, targetSwitched, target 없음', () => {
    const r = toolKit.ok(acq(null), { changed: true });
    expect(r.structuredContent).toStrictEqual({ ok: true, target: 'headless', changed: true });
    const c0 = r.content[0];
    expect(c0.type).toBe('text');
    expect(JSON.parse(c0.type === 'text' ? c0.text : 'null')).toStrictEqual(r.structuredContent);
    expect(toolKit.ok(acq('바뀌었다'), {}).structuredContent?.targetSwitched).toBe('바뀌었다');
    const n = toolKit.ok(null, { mode: 'auto' });
    expect('target' in (n.structuredContent ?? {})).toBe(false);
  });

  it('fail·image', () => {
    expect(toolKit.fail('x')).toStrictEqual({ isError: true, content: [{ type: 'text', text: 'x' }], structuredContent: { ok: false, error: 'x' } });
    const im = toolKit.image(acq(null), 'iVBOR', { width: 4 });
    expect(im.content[0]).toStrictEqual({ type: 'image', data: 'iVBOR', mimeType: 'image/png' });
    expect(im.content[1].type).toBe('text');
    expect(im.isError).toBeUndefined();
  });
});

describe('probe: 기준 5 guard', () => {
  it('Error·문자열·객체·거부된 Promise·정상', async () => {
    const boom = await toolKit.guard(async () => {
      throw new Error('boom');
    })(undefined);
    expect(boom).toStrictEqual(toolKit.fail('boom'));
    const oops = await toolKit.guard(async () => {
      throw 'oops';
    })(undefined);
    expect(oops.content[0]).toStrictEqual({ type: 'text', text: 'oops' });
    // 거부된 Promise(async 없이 Promise.reject)와 Error가 아닌 객체
    const obj = await toolKit.guard((): Promise<CallToolResult> => Promise.reject({ code: 1 }))(undefined);
    expect(obj).toStrictEqual(toolKit.fail('[object Object]'));
    const good = toolKit.ok(null, { a: 1 });
    expect(await toolKit.guard(async () => good)(undefined)).toBe(good);
  });
});

describe('probe: 기준 6 범위 오류 문구', () => {
  const two = summary({
    layers: [
      { id: 'l1', name: '배경', visible: true, opacity: 1 },
      { id: 'l2', name: '몸', visible: true, opacity: 1 },
    ],
  });
  it('layerError', () => {
    const m = toolKit.layerError(two, 5) ?? '';
    for (const part of ["0 '배경'", "1 '몸'", '0이 맨 아래', '레이어 5']) expect(m).toContain(part);
    expect(toolKit.layerError(two, 1)).toBeNull();
    expect(toolKit.layerError(two, undefined)).toBeNull();
  });
  it('frameError', () => {
    const six = summary({ frames: [0, 1, 2, 3, 4, 5].map((i) => ({ id: `f${i}`, duration: 100 })) });
    const m = toolKit.frameError(six, 6) ?? '';
    expect(m).toContain('0~5');
    expect(m).toContain('6');
    expect(toolKit.frameError(six, 5)).toBeNull();
  });
  it('pointError', () => {
    const s = summary({ width: 32, height: 32 });
    const m = toolKit.pointError(s, { x: 32, y: 0 }) ?? '';
    expect(m).toContain('0~31');
    expect(m).toContain('32×32');
    expect(m.startsWith('좌표 (32, 0)')).toBe(true);
    expect(toolKit.pointError(s, { x: 31, y: 31 })).toBeNull();
    // 가로와 세로가 다른 문서에서 x·y 범위가 뒤바뀌지 않는다
    const wide = summary({ width: 48, height: 24 });
    expect(toolKit.pointError(wide, { x: 40, y: 10 })).toBeNull();
    const w = toolKit.pointError(wide, { x: 10, y: 30 }, 'points[3]') ?? '';
    expect(w).toContain('points[3] (10, 30)');
    expect(w).toContain('x는 0~47');
    expect(w).toContain('y는 0~23');
    expect(w).toContain('48×24');
  });
});

describe('probe: 기준 7 changeInfo·hexToRgba', () => {
  it('changeInfo 4→5, 같음', async () => {
    const before = summary({ revision: 4 });
    const after = summary({ revision: 5, undoDepth: 7, redoDepth: 1, dirty: true, notice: 'n' });
    expect(await toolKit.changeInfo(target(after), before)).toStrictEqual({ changed: true, revision: 5, undoDepth: 7, redoDepth: 1, dirty: true, notice: 'n' });
    const same = summary({ revision: 4, undoDepth: 3 });
    expect(await toolKit.changeInfo(target(same), before)).toMatchObject({ changed: false, revision: 4, undoDepth: 3 });
  });
  it('hexToRgba', () => {
    expect(toolKit.hexToRgba('#08f8f880')).toStrictEqual({ r: 8, g: 248, b: 248, a: 128 });
    expect(() => toolKit.hexToRgba('#fff')).toThrow(Error);
    let msg = '';
    try {
      toolKit.hexToRgba('#fff');
    } catch (e) {
      msg = e instanceof Error ? e.message : '';
    }
    // schemas.color와 같은 문구
    const schemaMsg = toolKit.schemas.color('c').safeParse('#fff').error?.issues[0]?.message;
    expect(msg).toBe(schemaMsg);
  });
});
