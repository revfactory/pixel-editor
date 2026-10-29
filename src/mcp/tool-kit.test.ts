// mcp-tool-kit·fix-mcp-tool-kit(개정 6) 수용 기준 검사. 기대 문구와 값은 결과를 직접 적는다.
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEBUG_AUTOSAVE_NONE } from '../debug/types';
import type { DebugSummary } from '../debug/types';
import { toolKit } from './tool-kit';
import type { EditorTarget, TargetAcquired } from './types';

const COLOR_MESSAGE = "색은 '#rrggbb' 또는 '#rrggbbaa' 형식이다(예: '#08f8f8', 투명 '#00000000')";

interface SummaryParts {
  readonly width?: number;
  readonly height?: number;
  readonly layers?: DebugSummary['layers'];
  readonly frameCount?: number;
  readonly revision?: number;
  readonly undoDepth?: number;
  readonly redoDepth?: number;
  readonly dirty?: boolean;
  readonly notice?: string | null;
  readonly noticeSeq?: number | null;
}

/** 가짜 요약. 테스트가 보는 필드만 바꾸고 나머지는 고정값이다 */
function makeSummary(p: SummaryParts = {}): DebugSummary {
  const layers = p.layers ?? [{ id: 'l1', name: '레이어 1', visible: true, opacity: 1 }];
  const frameCount = p.frameCount ?? 1;
  return {
    name: '테스트',
    width: p.width ?? 32,
    height: p.height ?? 32,
    layers,
    frames: Array.from({ length: frameCount }, (_, i) => ({ id: `f${i + 1}`, duration: 100 })),
    activeLayerId: layers[0].id,
    activeLayerIndex: 0,
    activeFrame: 0,
    tool: 'pen',
    toolOptions: {
      brushSize: 1,
      pixelPerfect: false,
      fillMode: 'contiguous',
      shapeFilled: false,
      symmetry: false,
      symmetryAxis2: null,
    },
    primary: '#000000',
    secondary: '#ffffff',
    palette: ['#000000', '#ffffff'],
    selection: null,
    view: { zoom: 8, panX: 0, panY: 0, showGrid: true },
    onion: { enabled: false, before: 1, after: 1, opacity: 0.3 },
    effects: {
      outline: { placement: 'outside', neighbors: 4, color: '#000000' },
      replace: { from: '#000000', to: '#ffffff' },
      scope: 'cel',
    },
    preview: { playing: false, frame: 0, scale: 2, background: 'checker' },
    undoDepth: p.undoDepth ?? 0,
    redoDepth: p.redoDepth ?? 0,
    dirty: p.dirty ?? false,
    revision: p.revision ?? 0,
    notice: p.notice === undefined ? null : p.notice,
    noticeSeq: p.noticeSeq === undefined ? null : p.noticeSeq,
    autosave: DEBUG_AUTOSAVE_NONE,
    hover: null,
  };
}

// 매개변수가 없고 never를 돌려주는 함수는 어떤 비동기 훅 함수 자리에도 들어간다
const unused = async (): Promise<never> => {
  throw new Error('이 테스트에서 쓰지 않는 함수');
};

/** summary()만 동작하는 가짜 대상. 부를 때마다 summaries를 앞에서부터 하나씩 돌려준다 */
function fakeTarget(summaries: DebugSummary[], kind: 'headless' | 'live' = 'headless'): EditorTarget {
  let calls = 0;
  return {
    kind,
    label: '가짜 대상',
    summary: async () => {
      const s = summaries[Math.min(calls, summaries.length - 1)];
      calls += 1;
      return s;
    },
    getPixel: unused,
    getCompositePixel: unused,
    celHash: unused,
    celCopy: unused,
    alphaStats: unused,
    colorCounts: unused,
    run: unused,
    stroke: unused,
    exportPng: unused,
    exportSheet: unused,
    savePalette: unused,
    loadPalette: unused,
    saveProject: unused,
    loadProject: unused,
    drawPixelMap: unused,
    readPixelMap: unused,
    previewImage: unused,
  };
}

function acquired(kind: 'headless' | 'live', switched: string | null): TargetAcquired {
  return { target: fakeTarget([makeSummary()], kind), switched };
}

function textOf(r: CallToolResult, index = 0): string {
  const c = r.content[index];
  if (c === undefined || c.type !== 'text') throw new Error(`content[${index}]가 text가 아니다`);
  return c.text;
}

function issueMessages(r: { success: boolean; error?: { issues: readonly { message: string }[] } }): string[] {
  return r.error ? r.error.issues.map((i) => i.message) : [];
}

describe('schemas.color', () => {
  const color = toolKit.schemas.color('색');

  it("schemas.color('색')는 '#08f8f8', '#08F8F8', '#08f8f880'을 받는다", () => {
    expect(color.safeParse('#08f8f8')).toEqual({ success: true, data: '#08f8f8' });
    expect(color.safeParse('#08F8F8')).toEqual({ success: true, data: '#08F8F8' });
    expect(color.safeParse('#08f8f880')).toEqual({ success: true, data: '#08f8f880' });
    expect(color.safeParse('#00000000').success).toBe(true);
  });

  it("schemas.color('색')는 'red', '#fff', '#12345', ' #08f8f8', '08f8f8'을 거부하며, 거부 문구에 \"'#rrggbb'\"와 \"'#08f8f8'\"이 있다", () => {
    for (const bad of ['red', '#fff', '#12345', ' #08f8f8', '08f8f8', '#08f8f8 ', '#08f8f8f', '#08f8g8']) {
      const r = color.safeParse(bad);
      expect(r.success, bad).toBe(false);
      const messages = issueMessages(r);
      expect(messages, bad).toEqual([COLOR_MESSAGE]);
      expect(messages[0]).toContain("'#rrggbb'");
      expect(messages[0]).toContain("'#08f8f8'");
    }
  });

  it('color의 JSON 스키마에 형식(pattern)과 설명이 들어간다', () => {
    expect(z.toJSONSchema(color)).toMatchObject({
      type: 'string',
      pattern: '^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$',
      description: '색',
    });
  });
});

describe('schemas.layer·frame·path·overwrite', () => {
  it('z.toJSONSchema(schemas.layer())의 minimum이 0, maximum이 255이고 description이 있다', () => {
    const js = z.toJSONSchema(toolKit.schemas.layer());
    expect(js).toMatchObject({ type: 'integer', minimum: 0, maximum: 255 });
    expect(typeof js.description).toBe('string');
    expect(js.description).toContain('0이 맨 아래');
  });

  it('frame()의 maximum은 9999다', () => {
    const js = z.toJSONSchema(toolKit.schemas.frame());
    expect(js).toMatchObject({ type: 'integer', minimum: 0, maximum: 9999 });
    expect(typeof js.description).toBe('string');
  });

  it('layer·frame은 생략(undefined)과 범위 안 정수만 받는다', () => {
    const layer = toolKit.schemas.layer();
    expect(layer.safeParse(undefined).success).toBe(true);
    expect(layer.safeParse(0).success).toBe(true);
    expect(layer.safeParse(255).success).toBe(true);
    expect(layer.safeParse(256).success).toBe(false);
    expect(layer.safeParse(-1).success).toBe(false);
    expect(layer.safeParse(1.5).success).toBe(false);
    expect(layer.safeParse('1').success).toBe(false);
    const frame = toolKit.schemas.frame();
    expect(frame.safeParse(9999).success).toBe(true);
    expect(frame.safeParse(10000).success).toBe(false);
  });

  it('path는 1~512자 문자열, overwrite는 생략 가능한 boolean이고 둘 다 설명이 있다', () => {
    const path = toolKit.schemas.path('저장할 파일 경로');
    expect(z.toJSONSchema(path)).toMatchObject({ type: 'string', minLength: 1, maxLength: 512, description: '저장할 파일 경로' });
    expect(path.safeParse('').success).toBe(false);
    expect(path.safeParse('a'.repeat(512)).success).toBe(true);
    expect(path.safeParse('a'.repeat(513)).success).toBe(false);
    const overwrite = toolKit.schemas.overwrite();
    expect(z.toJSONSchema(overwrite)).toMatchObject({ type: 'boolean' });
    expect(typeof z.toJSONSchema(overwrite).description).toBe('string');
    expect(overwrite.safeParse(undefined).success).toBe(true);
    expect(overwrite.safeParse('true').success).toBe(false);
  });

  it('스키마 조각을 쓴 도구를 McpServer에 등록해 listTools하면 모든 properties에 description이 있다', async () => {
    const server = new McpServer({ name: 'kit-test', version: '1' });
    server.registerTool(
      'kit_probe',
      {
        description: '스키마 조각 확인용 도구',
        inputSchema: {
          color: toolKit.schemas.color('칠할 색'),
          layer: toolKit.schemas.layer(),
          frame: toolKit.schemas.frame(),
          path: toolKit.schemas.path('파일 경로(프로젝트 폴더 기준)'),
          overwrite: toolKit.schemas.overwrite(),
        },
      },
      toolKit.guard(async (args: { color: string }) => {
        if (args.color === '#ffffff') throw new Error('흰색은 받지 않는다');
        return toolKit.ok(null, { color: args.color });
      }),
    );
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === 'kit_probe');
      expect(tool).toBeDefined();
      const props = tool?.inputSchema.properties ?? {};
      expect(Object.keys(props).sort()).toEqual(['color', 'frame', 'layer', 'overwrite', 'path']);
      for (const [name, prop] of Object.entries(props)) {
        expect(prop, name).toHaveProperty('description');
        expect(typeof Object(prop).description, name).toBe('string');
        expect(String(Object(prop).description).length, name).toBeGreaterThan(0);
      }
      expect(tool?.inputSchema.required).toEqual(['color', 'path']);

      // SDK 입력 검사에서 막힌 색 형식 오류 문구가 Claude에게 그대로 전달된다
      const badColor = await client.callTool({ name: 'kit_probe', arguments: { color: 'red', path: 'a.png' } });
      expect(badColor.isError).toBe(true);
      expect(JSON.stringify(badColor.content)).toContain("'#rrggbb'");

      // guard로 감싼 처리 함수의 예외는 isError 결과가 되고 서버는 계속 응답한다
      const thrown = await client.callTool({ name: 'kit_probe', arguments: { color: '#ffffff', path: 'a.png' } });
      expect(thrown.isError).toBe(true);
      expect(thrown.content).toEqual([{ type: 'text', text: '흰색은 받지 않는다' }]);
      expect(thrown.structuredContent).toEqual({ ok: false, error: '흰색은 받지 않는다' });

      const fine = await client.callTool({ name: 'kit_probe', arguments: { color: '#08f8f8', path: 'a.png' } });
      expect(fine.isError).toBeFalsy();
      expect(fine.structuredContent).toEqual({ ok: true, color: '#08f8f8' });
    } finally {
      await client.close();
    }
  });
});

describe('ok·fail·image', () => {
  it("ok({target: {kind: 'headless'}, switched: null}, {changed: true})의 structuredContent가 {ok: true, target: 'headless', changed: true}이고 content[0].text를 JSON.parse한 값과 같다", () => {
    const r = toolKit.ok(acquired('headless', null), { changed: true });
    expect(r.structuredContent).toEqual({ ok: true, target: 'headless', changed: true });
    expect(r.content).toHaveLength(1);
    expect(JSON.parse(textOf(r))).toEqual({ ok: true, target: 'headless', changed: true });
    expect(r.isError).toBeUndefined();
    expect(Object.keys(r.structuredContent ?? {})).not.toContain('targetSwitched');
  });

  it('switched가 문자열이면 structuredContent.targetSwitched가 그 문자열이다', () => {
    const r = toolKit.ok(acquired('live', '브라우저 탭에 연결되어 live 대상으로 바뀌었다'), { revision: 3 });
    expect(r.structuredContent).toEqual({
      ok: true,
      target: 'live',
      revision: 3,
      targetSwitched: '브라우저 탭에 연결되어 live 대상으로 바뀌었다',
    });
    expect(JSON.parse(textOf(r))).toEqual(r.structuredContent);
  });

  it("ok(null, {mode: 'auto'})에는 target 키가 없다", () => {
    const r = toolKit.ok(null, { mode: 'auto' });
    expect(r.structuredContent).toEqual({ ok: true, mode: 'auto' });
    expect(Object.keys(r.structuredContent ?? {})).not.toContain('target');
    expect(JSON.parse(textOf(r))).toEqual({ ok: true, mode: 'auto' });
  });

  it('ok에 본문을 주지 않으면 ok와 target만 있다', () => {
    expect(toolKit.ok(acquired('headless', null)).structuredContent).toEqual({ ok: true, target: 'headless' });
  });

  it("fail('x')는 isError true, content[0].text 'x', structuredContent {ok: false, error: 'x'}다", () => {
    expect(toolKit.fail('x')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'x' }],
      structuredContent: { ok: false, error: 'x' },
    });
  });

  it("fail('x')와 fail('x', {target, switched: null})은 지금과 같다(isError true, text 'x', structuredContent {ok: false, error: 'x'})", () => {
    const plain = {
      isError: true,
      content: [{ type: 'text', text: 'x' }],
      structuredContent: { ok: false, error: 'x' },
    };
    expect(toolKit.fail('x', acquired('headless', null))).toEqual(plain);
    expect(toolKit.fail('x', acquired('live', null))).toEqual(plain);
    expect(toolKit.fail('x', null)).toEqual(plain);
    expect(toolKit.fail('x', undefined)).toEqual(plain);
    expect(Object.keys(toolKit.fail('x', acquired('headless', null)).structuredContent ?? {})).not.toContain('targetSwitched');
  });

  it("fail('x', {target, switched: 'S'})는 text가 '대상이 바뀌었다: S\\n이번 호출은 실패했다: x'이고 structuredContent가 {ok: false, error: (같은 문구), targetSwitched: 'S'}다", () => {
    const r = toolKit.fail('x', acquired('headless', 'S'));
    expect(r).toEqual({
      isError: true,
      content: [{ type: 'text', text: '대상이 바뀌었다: S\n이번 호출은 실패했다: x' }],
      structuredContent: { ok: false, error: '대상이 바뀌었다: S\n이번 호출은 실패했다: x', targetSwitched: 'S' },
    });
    // 한 줄에 하나씩: 첫 줄이 바뀐 사실, 둘째 줄이 실패 이유
    expect(textOf(r).split('\n')).toEqual(['대상이 바뀌었다: S', '이번 호출은 실패했다: x']);
  });

  it("image(…, 'iVBOR', {width: 4})의 content[0]이 {type: 'image', data: 'iVBOR', mimeType: 'image/png'}, content[1].type이 'text'다", () => {
    const r = toolKit.image(acquired('headless', null), 'iVBOR', { width: 4 });
    expect(r.content).toHaveLength(2);
    expect(r.content[0]).toEqual({ type: 'image', data: 'iVBOR', mimeType: 'image/png' });
    expect(r.content[1].type).toBe('text');
    expect(JSON.parse(textOf(r, 1))).toEqual({ ok: true, target: 'headless', width: 4 });
    expect(r.structuredContent).toEqual({ ok: true, target: 'headless', width: 4 });
  });

  it('image도 switched가 있으면 targetSwitched를 담는다', () => {
    const r = toolKit.image(acquired('headless', '탭 연결이 끊겨 headless로 돌아왔다'), 'AAAA');
    expect(r.structuredContent).toEqual({ ok: true, target: 'headless', targetSwitched: '탭 연결이 끊겨 headless로 돌아왔다' });
  });
});

describe('guard', () => {
  it("guard로 감싼 처리 함수가 Error('boom')을 던지면 결과가 fail('boom')과 같다", async () => {
    const wrapped = toolKit.guard(async (_: { n: number }) => {
      throw new Error('boom');
    });
    expect(await wrapped({ n: 1 })).toEqual(toolKit.fail('boom'));
  });

  it("문자열 'oops'를 던지면 text가 'oops'다", async () => {
    const wrapped = toolKit.guard(async (_: number) => {
      throw 'oops';
    });
    const r = await wrapped(0);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('oops');
    expect(r).toEqual(toolKit.fail('oops'));
  });

  it('Promise를 돌려주기 전에 동기로 던져도 fail 결과가 된다', async () => {
    const handler = (n: number): Promise<CallToolResult> => {
      if (n < 0) throw new RangeError('음수');
      return Promise.resolve(toolKit.fail('도달하지 않음'));
    };
    expect(await toolKit.guard(handler)(-1)).toEqual(toolKit.fail('음수'));
  });

  it('정상 결과는 그대로 돌려준다', async () => {
    const result = toolKit.ok(null, { value: 7 });
    let seen: { a: string } | null = null;
    const wrapped = toolKit.guard(async (args: { a: string }) => {
      seen = args;
      return result;
    });
    const r = await wrapped({ a: 'x' });
    expect(r).toBe(result);
    expect(seen).toEqual({ a: 'x' });
  });
});

describe('afterAcquire', () => {
  const S = '탭 연결이 끊겨 headless로 돌아왔다';

  it("afterAcquire(switched 'S'인 acquired, 거부하는 함수 Error('탭 응답 없음'))은 isError이고 text에 'S'와 '탭 응답 없음'이 있으며 structuredContent.targetSwitched가 'S'다", async () => {
    const acq = acquired('headless', S);
    const r = await toolKit.afterAcquire(acq, () => Promise.reject(new Error('탭 응답 없음')));
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 탭 응답 없음');
    expect(textOf(r)).toContain(S);
    expect(textOf(r)).toContain('탭 응답 없음');
    expect(r.structuredContent).toEqual({
      ok: false,
      error: '대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 탭 응답 없음',
      targetSwitched: S,
    });
  });

  it("afterAcquire에서 문자열 'y'를 던지면 text에 'y'가 있다", async () => {
    const r = await toolKit.afterAcquire(acquired('live', S), async () => {
      throw 'y';
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: y');
    expect(r.structuredContent).toEqual({
      ok: false,
      error: '대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: y',
      targetSwitched: S,
    });
  });

  it('afterAcquire에서 run이 kit.ok(...) 결과를 돌려주면 같은 객체를 돌려준다', async () => {
    const acq = acquired('headless', S);
    const result = toolKit.ok(acq, { changed: true });
    expect(await toolKit.afterAcquire(acq, async () => result)).toBe(result);
    // run이 직접 만든 실패 결과도 손대지 않는다
    const failed = toolKit.fail('레이어 7이 없다', acq);
    expect(await toolKit.afterAcquire(acq, async () => failed)).toBe(failed);
  });

  it('afterAcquire는 switched가 null이면 예외를 fail(문구)와 같은 결과로 바꾼다', async () => {
    const r = await toolKit.afterAcquire(acquired('headless', null), async () => {
      throw new Error('선택 삭제: 선택 영역이 없다');
    });
    expect(r).toEqual(toolKit.fail('선택 삭제: 선택 영역이 없다'));
  });

  it('afterAcquire는 run이 Promise를 돌려주기 전에 동기로 던져도 밖으로 던지지 않고 실패 결과를 돌려준다', async () => {
    const run = (): Promise<CallToolResult> => {
      throw new RangeError('동기 예외');
    };
    const pending = toolKit.afterAcquire(acquired('headless', S), run);
    await expect(pending).resolves.toEqual({
      isError: true,
      content: [{ type: 'text', text: '대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 동기 예외' }],
      structuredContent: {
        ok: false,
        error: '대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 동기 예외',
        targetSwitched: S,
      },
    });
  });

  it('guard 안에서 afterAcquire를 쓴 도구는 대상이 바뀐 첫 호출이 실패해도 Claude가 받는 결과에 targetSwitched가 있다(B42)', async () => {
    // acquire를 부를 때마다 switched를 앞에서부터 하나씩 돌려주는 가짜(첫 호출만 대상이 바뀜)
    const switches: (string | null)[] = [S, null];
    let calls = 0;
    const acquire = (): TargetAcquired => {
      const switched = switches[Math.min(calls, switches.length - 1)];
      calls += 1;
      return acquired('headless', switched);
    };
    const server = new McpServer({ name: 'kit-test', version: '1' });
    const shape = { layer: toolKit.schemas.layer() };
    server.registerTool(
      'kit_after',
      { description: 'afterAcquire 확인용 도구', inputSchema: shape },
      toolKit.guard(async (args: { layer?: number }) => {
        const acq = acquire();
        return toolKit.afterAcquire(acq, async () => {
          const before = await acq.target.summary();
          const err = toolKit.layerError(before, args.layer);
          if (err !== null) return toolKit.fail(err, acq);
          throw new Error('훅이 거부했다');
        });
      }),
    );
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    try {
      // 첫 호출: 입력 검사 실패에도 바뀐 사실이 실린다
      const first = await client.callTool({ name: 'kit_after', arguments: { layer: 3 } });
      expect(first.isError).toBe(true);
      expect(first.structuredContent).toEqual({
        ok: false,
        error: "대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 레이어 3이 없다. 있는 레이어(0이 맨 아래): 0 '레이어 1'(l1)",
        targetSwitched: S,
      });
      expect(first.content).toEqual([
        {
          type: 'text',
          text: "대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다\n이번 호출은 실패했다: 레이어 3이 없다. 있는 레이어(0이 맨 아래): 0 '레이어 1'(l1)",
        },
      ]);
      // 둘째 호출: 대상이 그대로이면 예외 문구만 온다
      const second = await client.callTool({ name: 'kit_after', arguments: { layer: 0 } });
      expect(second.isError).toBe(true);
      expect(second.structuredContent).toEqual({ ok: false, error: '훅이 거부했다' });
      expect(second.content).toEqual([{ type: 'text', text: '훅이 거부했다' }]);
    } finally {
      await client.close();
    }
  });
});

describe('범위 오류 문구', () => {
  const twoLayers = makeSummary({
    layers: [
      { id: 'l1', name: '배경', visible: true, opacity: 1 },
      { id: 'l2', name: '몸', visible: true, opacity: 1 },
    ],
  });

  it("레이어 두 개('배경' l1, '몸' l2) 요약에서 layerError(s, 5)에 \"0 '배경'\", \"1 '몸'\", '0이 맨 아래'가 있다", () => {
    const msg = toolKit.layerError(twoLayers, 5);
    expect(msg).toBe("레이어 5가 없다. 있는 레이어(0이 맨 아래): 0 '배경'(l1), 1 '몸'(l2)");
    expect(msg).toContain("0 '배경'");
    expect(msg).toContain("1 '몸'");
    expect(msg).toContain('0이 맨 아래');
  });

  it('layerError(s, 1)과 layerError(s, undefined)는 null이다', () => {
    expect(toolKit.layerError(twoLayers, 1)).toBeNull();
    expect(toolKit.layerError(twoLayers, 0)).toBeNull();
    expect(toolKit.layerError(twoLayers, undefined)).toBeNull();
  });

  it('layerError는 레이어 수와 같은 번호, 음수, 소수를 거부하고 레이어 하나뿐인 문서도 목록을 보여 준다', () => {
    expect(toolKit.layerError(twoLayers, 2)).toBe("레이어 2가 없다. 있는 레이어(0이 맨 아래): 0 '배경'(l1), 1 '몸'(l2)");
    expect(toolKit.layerError(twoLayers, -1)).toBe("레이어 -1이 없다. 있는 레이어(0이 맨 아래): 0 '배경'(l1), 1 '몸'(l2)");
    expect(toolKit.layerError(twoLayers, 0.5)).not.toBeNull();
    const one = makeSummary({ layers: [{ id: 'base', name: '레이어 1', visible: true, opacity: 1 }] });
    expect(toolKit.layerError(one, 0)).toBeNull();
    expect(toolKit.layerError(one, 3)).toBe("레이어 3이 없다. 있는 레이어(0이 맨 아래): 0 '레이어 1'(base)");
  });

  it("프레임 6개 요약에서 frameError(s, 6)에 '0~5'가 있다", () => {
    const six = makeSummary({ frameCount: 6 });
    const msg = toolKit.frameError(six, 6);
    expect(msg).toBe('프레임 6이 없다. 프레임은 0~5이다(모두 6개)');
    expect(msg).toContain('0~5');
    expect(toolKit.frameError(six, 5)).toBeNull();
    expect(toolKit.frameError(six, 0)).toBeNull();
    expect(toolKit.frameError(six, undefined)).toBeNull();
    expect(toolKit.frameError(six, 9)).toBe('프레임 9가 없다. 프레임은 0~5이다(모두 6개)');
  });

  it('프레임 하나뿐인 문서에서 frameError(s, 1)은 0~0과 모두 1개를 알린다', () => {
    expect(toolKit.frameError(makeSummary({ frameCount: 1 }), 1)).toBe('프레임 1이 없다. 프레임은 0~0이다(모두 1개)');
  });

  it("32×32 요약에서 pointError(s, {x: 32, y: 0})에 '0~31'과 '32×32'가 있다", () => {
    const s = makeSummary({ width: 32, height: 32 });
    const msg = toolKit.pointError(s, { x: 32, y: 0 });
    expect(msg).toBe('좌표 (32, 0)이 문서 밖이다. x는 0~31, y는 0~31이어야 한다(문서 32×32)');
    expect(msg).toContain('0~31');
    expect(msg).toContain('32×32');
  });

  it('pointError는 문서 경계 안(0,0)·(W−1,H−1)이면 null, 음수나 H 이상이면 문구를 돌려주고 what을 앞에 쓴다', () => {
    const s = makeSummary({ width: 24, height: 16 });
    expect(toolKit.pointError(s, { x: 0, y: 0 })).toBeNull();
    expect(toolKit.pointError(s, { x: 23, y: 15 })).toBeNull();
    expect(toolKit.pointError(s, { x: 0, y: 16 })).toBe('좌표 (0, 16)이 문서 밖이다. x는 0~23, y는 0~15이어야 한다(문서 24×16)');
    expect(toolKit.pointError(s, { x: -1, y: 4 }, '시작점')).toBe(
      '시작점 (-1, 4)가 문서 밖이다. x는 0~23, y는 0~15이어야 한다(문서 24×16)',
    );
  });

  it('1×1 문서에서는 (0, 0)만 안이다', () => {
    const s = makeSummary({ width: 1, height: 1 });
    expect(toolKit.pointError(s, { x: 0, y: 0 })).toBeNull();
    expect(toolKit.pointError(s, { x: 1, y: 1 })).toBe('좌표 (1, 1)이 문서 밖이다. x는 0~0, y는 0~0이어야 한다(문서 1×1)');
  });
});

describe('changeInfo·hexToRgba·expectOk', () => {
  it('changeInfo는 가짜 대상의 summary revision이 4 → 5면 changed true이고 undoDepth·redoDepth·dirty·notice를 after 값으로 담는다', async () => {
    // 이 호출이 알림을 띄웠다(번호 없음 → 1)
    const before = makeSummary({ revision: 4, undoDepth: 2, redoDepth: 1, dirty: false, notice: null, noticeSeq: null });
    const after = makeSummary({ revision: 5, undoDepth: 3, redoDepth: 0, dirty: true, notice: '외곽선을 적용했다', noticeSeq: 1 });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: true, revision: 5, undoDepth: 3, redoDepth: 0, dirty: true, notice: '외곽선을 적용했다' });
  });

  it('changeInfo는 revision이 같으면 changed false다', async () => {
    // 바뀐 화소는 없지만 이 호출이 알림을 띄웠다(번호 2 → 3)
    const before = makeSummary({ revision: 4, undoDepth: 2, redoDepth: 0, dirty: true, notice: null, noticeSeq: 2 });
    const after = makeSummary({ revision: 4, undoDepth: 2, redoDepth: 0, dirty: true, notice: '바뀐 화소가 없다', noticeSeq: 3 });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: false, revision: 4, undoDepth: 2, redoDepth: 0, dirty: true, notice: '바뀐 화소가 없다' });
  });

  it("changeInfo: before.noticeSeq 3, after.noticeSeq 3·notice '외곽선 8화소'면 notice null", async () => {
    // 앞 호출이 띄운 알림이 상태 표시줄에 그대로 남아 있다
    const before = makeSummary({ revision: 7, notice: '외곽선 8화소', noticeSeq: 3 });
    const after = makeSummary({ revision: 8, undoDepth: 1, redoDepth: 0, dirty: true, notice: '외곽선 8화소', noticeSeq: 3 });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: true, revision: 8, undoDepth: 1, redoDepth: 0, dirty: true, notice: null });
  });

  it("changeInfo: after.noticeSeq 4면 notice '외곽선 8화소'", async () => {
    // 같은 문구가 다시 떠도(외곽선 두 번) 번호가 바뀌었으면 이번 호출의 알림이다
    const before = makeSummary({ revision: 7, notice: '외곽선 8화소', noticeSeq: 3 });
    const after = makeSummary({ revision: 8, undoDepth: 1, redoDepth: 0, dirty: true, notice: '외곽선 8화소', noticeSeq: 4 });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: true, revision: 8, undoDepth: 1, redoDepth: 0, dirty: true, notice: '외곽선 8화소' });
  });

  it('changeInfo: before 3, after null(알림 지움)이면 notice null', async () => {
    const before = makeSummary({ revision: 2, notice: '외곽선 8화소', noticeSeq: 3 });
    const after = makeSummary({ revision: 2, notice: null, noticeSeq: null });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: false, revision: 2, undoDepth: 0, redoDepth: 0, dirty: false, notice: null });
  });

  it('changeInfo: 알림이 없던 문서(before null)에서 after도 null이면 notice null이다', async () => {
    const before = makeSummary({ revision: 0, noticeSeq: null });
    const after = makeSummary({ revision: 1, undoDepth: 1, dirty: true, noticeSeq: null });
    const info = await toolKit.changeInfo(fakeTarget([after]), before);
    expect(info).toEqual({ changed: true, revision: 1, undoDepth: 1, redoDepth: 0, dirty: true, notice: null });
  });

  it('changeInfo는 before를 다시 읽지 않고 대상의 summary를 한 번만 읽는다', async () => {
    let reads = 0;
    const after = makeSummary({ revision: 5, notice: '색 3개를 바꿨다', noticeSeq: 9 });
    const base = fakeTarget([after]);
    const counting: EditorTarget = {
      ...base,
      summary: async () => {
        reads += 1;
        return base.summary();
      },
    };
    const info = await toolKit.changeInfo(counting, makeSummary({ revision: 4, noticeSeq: 8 }));
    expect(reads).toBe(1);
    expect(info.notice).toBe('색 3개를 바꿨다');
  });

  it("hexToRgba('#08f8f880')은 {r: 8, g: 248, b: 248, a: 128}이다", () => {
    expect(toolKit.hexToRgba('#08f8f880')).toEqual({ r: 8, g: 248, b: 248, a: 128 });
    expect(toolKit.hexToRgba('#08F8F8')).toEqual({ r: 8, g: 248, b: 248, a: 255 });
    expect(toolKit.hexToRgba('#00000000')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it("hexToRgba('#fff')는 Error다", () => {
    expect(() => toolKit.hexToRgba('#fff')).toThrow(new Error(COLOR_MESSAGE));
    expect(() => toolKit.hexToRgba(' #08f8f8')).toThrow(COLOR_MESSAGE);
    expect(() => toolKit.hexToRgba('08f8f8')).toThrow(COLOR_MESSAGE);
  });

  it('expectOk는 ok=false면 "무엇: 이유" Error를 던지고 ok=true면 아무것도 하지 않는다', () => {
    expect(() => toolKit.expectOk({ ok: false, message: '선택 영역이 없다' }, '선택 삭제')).toThrow(
      new Error('선택 삭제: 선택 영역이 없다'),
    );
    expect(() => toolKit.expectOk({ ok: true }, '선택 삭제')).not.toThrow();
    expect(() => toolKit.expectOk({ ok: true, message: '바뀐 것이 없다' }, '선택 삭제')).not.toThrow();
  });
});

describe('stdout 보호', () => {
  it('src/mcp/tool-kit.ts에 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const source = readFileSync(new URL('./tool-kit.ts', import.meta.url), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source.match(/console\s*\.\s*(log|info|debug)\b/g)).toBeNull();
  });
});
