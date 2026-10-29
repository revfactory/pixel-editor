// QA 확인용 테스트(debug-hook-mcp 1회차). 소스는 고치지 않는다.
// 구현 담당 테스트와 다른 좌표·배치·문서로 수용 기준을 다시 확인하고, 검사 순서·영역 기준 격자·상태 불변을 관찰한다.
// 기대 색은 계약 blendOver 식으로 손 계산했다(주석에 계산 과정).
import { describe, expect, it, vi } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { colorApi } from '../../src/core/color';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { FILE_ACTION_TYPES } from '../../src/core/types';
import type { Action, ActionResult, CoreAction, EditorStore, PixelBuffer, PixelDocument } from '../../src/core/types';
import { debugApi } from '../../src/debug/hook';
import type { PixelMapDrawInput, PxeDebugApi } from '../../src/debug/types';
import { base64Api } from '../../src/io/base64';
import { pngApi } from '../../src/io/png';
import { projectApi } from '../../src/io/project';
import type { CanvasMetrics } from '../../src/render/types';
import { createFillTool } from '../../src/tools/bucket';
import { createEyedropperTool } from '../../src/tools/eyedropper';
import { createEraserTool, createPenTool } from '../../src/tools/pen';
import { createMoveTool, createSelectTool } from '../../src/tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../../src/tools/shapes';
import type { ToolContext, ToolRegistry } from '../../src/tools/types';
import type { Dispatch } from '../../src/ui/types';

const METRICS: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };

function tools(): ToolRegistry {
  return {
    pen: createPenTool(),
    eraser: createEraserTool(),
    fill: createFillTool(),
    eyedropper: createEyedropperTool(),
    line: createLineTool(),
    rect: createRectTool(),
    ellipse: createEllipseTool(),
    select: createSelectTool(),
    move: createMoveTool(),
  };
}

function isCore(a: Action): a is CoreAction {
  return !FILE_ACTION_TYPES.some((t) => t === a.type);
}

function make(doc: PixelDocument = documentApi.create({ width: 32, height: 32 })): { store: EditorStore; api: PxeDebugApi } {
  const store = storeApi.create(doc);
  const toolContext: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch: (a) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const dispatch: Dispatch = (action) =>
    isCore(action) ? actionsApi.apply(store, action) : Promise.resolve({ ok: false, message: 'file' });
  const api = debugApi.install(
    { store, dispatch, tools: tools(), toolContext, renderer: { metrics: () => METRICS }, previewFrame: () => 0 },
    {},
  );
  return { store, api };
}

function ok(r: ActionResult): void {
  if (!r.ok) throw new Error(r.message ?? 'fail');
}

function decode(png: string): PixelBuffer {
  return pngApi.decode(base64Api.decode(png));
}

function hex(buf: PixelBuffer, x: number, y: number): string {
  return colorApi.toHex(bufferApi.get(buf, x, y));
}

function json(text: string): PixelMapDrawInput {
  const v: PixelMapDrawInput = JSON.parse(text);
  return v;
}

describe('drawPixelMap 검사 순서(spec: rows → x·y → 키 → 값 → 문자 → 셀 → 범위 → 숨김)', () => {
  it('앞 단계 오류가 뒤 단계 오류보다 먼저 보고된다', async () => {
    const { api } = make();
    // rows 오류 + x 오류 + 값 오류 → rows
    const a = api.drawPixelMap(json('{"rows": ["KK", "K"], "legend": {"K": "red"}, "x": 1.5}'));
    expect(a.message).toContain('rows[1]');
    // x 오류 + 키 오류 → x
    const b = api.drawPixelMap({ rows: ['K'], legend: { K: '#080808', AB: '#080808' }, x: 1.5 });
    expect(b.message).toContain('정수');
    expect(b.message).not.toContain('AB');
    // 키 오류 + 값 오류 → 키
    const c = api.drawPixelMap(json('{"rows": ["K"], "legend": {"K": "red", "AB": "#080808"}}'));
    expect(c.message).toContain('AB');
    expect(c.message).not.toContain('red');
    // 값 오류 + 없는 문자 → 값
    const d = api.drawPixelMap(json('{"rows": ["KZ"], "legend": {"K": "red"}}'));
    expect(d.message).toContain('red');
    // 없는 문자 + 셀 오류 → 문자
    const e = api.drawPixelMap({ rows: ['KZ'], legend: { K: '#080808' } }, { layer: 5 });
    expect(e.message).toContain("'Z'");
    // 셀 오류 + 범위 오류 → 셀(레이어 범위 0~0, 프레임 범위 0~0)
    const f = api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 40 }, { layer: 5 });
    expect(f.message).toContain('0~0');
    expect(f.message).not.toContain('32×32');
    // 범위 오류 + 숨김 → 범위
    ok(await api.run({ type: 'layer.setProps', props: { visible: false } }));
    const g = api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 40 });
    expect(g.message).toContain('x 0~31');
    expect(g.message).not.toContain('보이');
  });

  it('실패하면 트랜잭션을 열지 않고 저장소 알림도 없다. 성공하면 라벨 화소 격자 그리기로 한 번 연다', () => {
    const { store, api } = make();
    const spy = vi.spyOn(store.history, 'beginTransaction');
    let notes = 0;
    store.subscribe(() => {
      notes++;
    });
    const bad = api.drawPixelMap({ rows: ['K'], legend: { K: '#fff' } });
    expect(bad.ok).toBe(false);
    expect(spy).toHaveBeenCalledTimes(0);
    expect(notes).toBe(0);
    const good = api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 9, y: 9 });
    expect(good).toEqual({ ok: true, changed: 1 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('화소 격자 그리기');
    expect(notes).toBeGreaterThan(0);
    const s = api.summary();
    expect(s.dirty).toBe(true);
    expect(s.revision).toBe(1);
  });

  it('성공한 그리기는 실행 취소 뒤 다시 실행하면 같은 화소로 돌아온다', async () => {
    const { api } = make();
    expect(api.drawPixelMap({ rows: ['KC', 'CK'], legend: { K: '#080808', C: '#08f8f8' }, x: 30, y: 30 })).toEqual({
      ok: true,
      changed: 4,
    });
    const h = api.celHash();
    ok(await api.run({ type: 'edit.undo' }));
    expect(api.getPixel(31, 31)).toBe('#00000000');
    ok(await api.run({ type: 'edit.redo' }));
    expect(api.celHash()).toBe(h);
  });
});

describe('readPixelMap 문자 배정', () => {
  it('32×32 기본 문서 (5,10)부터 네 색을 칠해 읽으면 PQIJ, 둘레 투명은 .', () => {
    const { api } = make();
    expect(
      api.drawPixelMap({
        rows: ['abcd'],
        legend: { a: '#123456', b: '#08080880', c: '#08f8f8', d: '#c808f8' },
        x: 5,
        y: 10,
      }),
    ).toEqual({ ok: true, changed: 4 });
    expect(api.readPixelMap({ x: 5, y: 10, width: 4, height: 1 })).toEqual({
      rect: { x: 5, y: 10, w: 4, h: 1 },
      rows: ['PQIJ'],
      legend: { P: '#123456', Q: '#08080880', I: '#08f8f8', J: '#c808f8' },
      truncatedFrom: null,
    });
    expect(api.readPixelMap({ x: 4, y: 10, width: 6, height: 1 }).rows).toEqual(['.PQIJ.']);
  });

  it('팔레트 밖 색은 열 우선이 아니라 행 우선으로 처음 나온 순서다', () => {
    const { api } = make(documentApi.create({ width: 2, height: 2 }));
    // (1,0)=#aaaaaa, (0,1)=#bbbbbb, (1,1)=#aaaaaa. 행 우선이면 #aaaaaa가 P(15번째), #bbbbbb가 Q
    expect(api.drawPixelMap({ rows: ['.a', 'ba'], legend: { a: '#aaaaaa', b: '#bbbbbb', '.': null } }).changed).toBe(3);
    expect(api.readPixelMap()).toEqual({
      rect: { x: 0, y: 0, w: 2, h: 2 },
      rows: ['.P', 'QP'],
      legend: { P: '#aaaaaa', Q: '#bbbbbb', '.': '#00000000' },
      truncatedFrom: null,
    });
  });

  it('대문자로 칠한 색도 범례는 소문자, 세로만 넘는 문서는 세로만 자른다, 레이어 id로 읽는다', async () => {
    const { api } = make(documentApi.create({ width: 10, height: 100 }));
    expect(api.drawPixelMap({ rows: ['X'], legend: { X: '#ABCDEF' }, x: 9, y: 99 }).changed).toBe(1);
    const r = api.readPixelMap({ x: 9, y: 99 });
    expect(r.legend).toEqual({ P: '#abcdef' });
    const all = api.readPixelMap();
    expect(all.rect).toEqual({ x: 0, y: 0, w: 10, h: 64 });
    expect(all.truncatedFrom).toEqual({ x: 0, y: 0, w: 10, h: 100 });
    ok(await api.run({ type: 'layer.add' }));
    const bottomId = api.summary().layers[0].id;
    expect(api.readPixelMap({ x: 9, y: 99, layer: bottomId }).rows).toEqual(['P']);
    expect(api.readPixelMap({ x: 9, y: 99 }).rows).toEqual(['.']);
  });

  it('읽기와 미리보기는 상태를 바꾸지 않는다', async () => {
    const { api } = make();
    ok(await api.run({ type: 'layer.add' }));
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }, { layer: 0 }).changed).toBe(1);
    const before = api.summary();
    const h0 = api.celHash({ layer: 0 });
    api.readPixelMap({ layer: 0 });
    api.readPixelMap({ source: 'composite' });
    api.previewImage({ layer: 0, background: 'transparent' });
    api.previewImage({ frame: 'all' });
    const after = api.summary();
    expect(api.celHash({ layer: 0 })).toBe(h0);
    expect([after.revision, after.undoDepth, after.dirty]).toEqual([before.revision, before.undoDepth, before.dirty]);
  });
});

describe('previewImage 화소', () => {
  it("반투명 '#08f8f880'이 체커 A 위에서 '#21999f'가 된다(배율 16, 격자선 아닌 (20, 4))", () => {
    // srcA = 128/255 = 0.50196. r = 8×0.50196 + 58×0.49804 = 32.90 → 33(0x21)
    // g = 248×0.50196 + 58×0.49804 = 153.37 → 153(0x99), b = 124.49 + 70×0.49804 = 159.35 → 159(0x9f)
    const { api } = make();
    expect(api.drawPixelMap({ rows: ['.h'], legend: { h: '#08f8f880', '.': null } }).changed).toBe(1);
    const img = decode(api.previewImage().png);
    expect(hex(img, 20, 4)).toBe('#21999f');
  });

  it('두 프레임(배율 7)에서 격자선과 체커는 프레임 영역 왼쪽 위 기준이다', async () => {
    const { api } = make();
    ok(await api.run({ type: 'frame.add' }));
    const p = api.previewImage({ frame: 'all' });
    // 배율 = max(1, min(floor((512 − 2)/64), floor(512/32))) = min(7, 16) = 7. 가로 2×224 + 2 = 450
    expect({ w: p.width, h: p.height, s: p.scale, f: p.frames }).toEqual({ w: 450, h: 224, s: 7, f: [0, 1] });
    const img = decode(p.png);
    expect(hex(img, 224, 3)).toBe('#1b1b22');
    expect(hex(img, 225, 100)).toBe('#1b1b22');
    // 두 번째 영역 X=226. 영역 x 0은 원본 x 0 주선, 체커 A 위:
    // srcA = 176/255 = 0.69020. r = 192×0.69020 + 58×0.30980 = 150.49 → 150(0x96), b = 132.52 + 70×0.30980 = 154.20 → 154(0x9a)
    expect(hex(img, 226, 3)).toBe('#96969a');
    // 영역 x 7은 원본 x 1 보조선, 체커 A 위: srcA = 96/255 = 0.37647
    // r = 128×0.37647 + 58×0.62353 = 84.35 → 84(0x54), b = 48.19 + 70×0.62353 = 91.84 → 92(0x5c)
    expect(hex(img, 233, 3)).toBe('#54545c');
    // 전체 좌표 기준이면 226 % 7 = 2라 선이 아니다. 아래는 격자 없는 그림의 영역 기준 체커:
    // X=232는 영역 x 6 → 칸 0(짝수, A). 전체 좌표 기준이면 floor(232/8)=29(홀수, B)
    const plain = decode(api.previewImage({ frame: 'all', grid: false }).png);
    expect(hex(plain, 232, 1)).toBe('#3a3a46');
    expect(hex(plain, 234, 1)).toBe('#2e2e38');
  });

  it("투명 배경에 격자선만 덮으면 '#80808060'이다", () => {
    const { api } = make();
    const img = decode(api.previewImage({ background: 'transparent' }).png);
    expect(hex(img, 16, 40)).toBe('#80808060');
    expect(bufferApi.get(img, 40, 40).a).toBe(0);
  });

  it('layer와 frame all을 함께 주면 각 프레임의 그 레이어 셀을 그린다', async () => {
    const { api } = make();
    ok(await api.run({ type: 'frame.add' }));
    ok(await api.run({ type: 'layer.add' }));
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }, { layer: 0, frame: 1 }).changed).toBe(1);
    ok(await api.run({ type: 'layer.setProps', layerId: api.summary().layers[0].id, props: { visible: false } }));
    const img = decode(api.previewImage({ frame: 'all', layer: 0, grid: false }).png);
    expect(hex(img, 226, 0)).toBe('#080808');
    expect(hex(img, 232, 6)).toBe('#080808');
    expect(hex(img, 0, 0)).toBe('#3a3a46');
    const comp = decode(api.previewImage({ frame: 'all', grid: false }).png);
    expect(hex(comp, 226, 0)).toBe('#3a3a46');
  });

  it('활성 프레임이 기본이고, 400×400 6프레임은 상한 Error, 3프레임은 배율 1로 그린다', async () => {
    const { api } = make();
    ok(await api.run({ type: 'frame.add' }));
    ok(await api.run({ type: 'frame.add' }));
    ok(await api.run({ type: 'frame.select', index: 2 }));
    expect(api.previewImage().frames).toEqual([2]);

    const big = make(documentApi.create({ width: 400, height: 400 })).api;
    for (let i = 0; i < 2; i++) ok(await big.run({ type: 'frame.add' }));
    const three = big.previewImage({ frame: 'all' });
    expect([three.scale, three.width, three.height]).toEqual([1, 1204, 400]);
    for (let i = 0; i < 3; i++) ok(await big.run({ type: 'frame.add' }));
    expect(() => big.previewImage({ frame: 'all' })).toThrow(/2048/);
  });

  it('maxSize 1024는 32×32에서 배율 32, 1024×1024', () => {
    const { api } = make();
    const p = api.previewImage({ maxSize: 1024 });
    expect([p.scale, p.width, p.height]).toEqual([32, 1024, 1024]);
  });
});

describe('summary.effects·saveProject', () => {
  it('replace 색의 알파가 255가 아니면 8자리로 보인다', async () => {
    const { api } = make();
    ok(
      await api.run({
        type: 'effects.set',
        patch: { replace: { from: { r: 1, g: 2, b: 3, a: 4 }, to: { r: 0xff, g: 0xee, b: 0xdd, a: 255 } } },
      }),
    );
    expect(api.summary().effects.replace).toEqual({ from: '#01020304', to: '#ffeedd' });
  });

  it('saveProject 텍스트는 projectApi.serialize와 같고 markSaved true는 dirty만 false로 바꾼다', async () => {
    const { store, api } = make();
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }).ok).toBe(true);
    expect(api.saveProject()).toBe(projectApi.serialize(store.getState().doc));
    expect(api.summary().dirty).toBe(true);
    api.saveProject({ markSaved: true });
    expect(api.summary().dirty).toBe(false);
    // 실행 취소는 그대로 가능하다
    ok(await api.run({ type: 'edit.undo' }));
    expect(api.getPixel(0, 0)).toBe('#00000000');
  });
});

describe('변이 시험에서 구현 담당 테스트가 놓친 규칙', () => {
  it('범례 값 null 칸은 이미 칠한 화소를 건드리지 않는다(spec (2) 범례 값이 null이 아닌 칸만 쓴다)', () => {
    const { api } = make();
    expect(api.drawPixelMap({ rows: ['MMM'], legend: { M: '#c808f8' }, x: 2, y: 3 }).changed).toBe(3);
    // X3 격자의 (3,3)은 '.': null이다. 기존 '#c808f8'이 남아야 한다
    expect(api.drawPixelMap({ rows: ['K.K', '.K.', 'K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 })).toEqual({
      ok: true,
      changed: 5,
    });
    expect(api.getPixel(3, 3)).toBe('#c808f8');
    expect(api.getPixel(2, 3)).toBe('#080808');
  });

  it('가로 주선(원본 y 8)과, 보조 세로선·주 가로선 교차점은 주선 색이다', () => {
    const { api } = make();
    const img = decode(api.previewImage().png);
    // (40, 128): 원본 y 8 가로 주선, 체커 칸 5+16=21 홀수(B #2e2e38 = 46,46,56)
    // r = 192×0.69020 + 46×0.30980 = 146.77 → 147(0x93), b = 132.52 + 56×0.30980 = 149.87 → 150(0x96)
    expect(hex(img, 40, 128)).toBe('#939396');
    // (16, 128): 세로는 원본 x 1(보조), 가로는 원본 y 8(주) → 하나라도 주선이면 주선. 체커 칸 2+16=18 짝수(A)
    expect(hex(img, 16, 128)).toBe('#96969a');
  });
});
