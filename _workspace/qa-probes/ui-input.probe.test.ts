// ui-input QA 확인용 테스트(검증 담당 작성). src를 고치지 않고 구현을 바깥에서 검사한다.
// 1) B16: 디버그 훅과 같은 식(viewportApi.pixelToClient)으로 얻은 화소 중심을 컨트롤러에 넣으면 그 화소가 도구에 간다(무작위 배치·비율·줌·팬)
// 2) 경계 ±0.5 css px: hover(커서 미리보기)와 도구가 받은 칸이 같고, 기대 칸은 손으로 정한 규칙(경계 안쪽 = 그 화소)과 같다
// 3) match가 어떤 이벤트에서도 key 속성을 읽지 않는다(읽으면 예외를 내는 Proxy)
// 4) 수용 기준 표를 검증 담당이 따로 적은 기대값으로 다시 확인
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { ZOOM_LEVELS } from '../../src/core/types';
import type { Action, ActionResult, CoreAction, ToolId } from '../../src/core/types';
import type { CanvasMetrics } from '../../src/render/types';
import { viewportApi } from '../../src/render/viewport';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../../src/tools/types';
import { canvasInputApi, createCanvasInputController } from '../../src/ui/canvas-input';
import { createKeydownHandler, keymapApi } from '../../src/ui/keymap';
import { DEFAULT_KEYMAP } from '../../src/ui/types';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function recTool(id: ToolId, log: string[], busy = true): Tool {
  let down = false;
  return {
    id,
    cursor: id,
    down: (_c, p) => {
      down = true;
      log.push(`${id}.down ${p.x},${p.y}`);
    },
    move: (_c, p) => log.push(`${id}.move ${p.x},${p.y}`),
    up: (_c, p) => {
      down = false;
      log.push(`${id}.up ${p.x},${p.y}`);
    },
    cancel: () => {
      down = false;
      log.push(`${id}.cancel`);
    },
    isBusy: () => busy && down,
    footprint: (_s, p) => [p],
  };
}

function rig(w: number, h: number, metrics: CanvasMetrics, busy = true) {
  const store = storeApi.create(documentApi.create({ width: w, height: h }));
  const log: string[] = [];
  const dispatch = (a: Action): ActionResult => actionsApi.apply(store, a as CoreAction);
  const ids: ToolId[] = ['pen', 'eraser', 'fill', 'eyedropper', 'line', 'rect', 'ellipse', 'select', 'move'];
  const tools = Object.fromEntries(ids.map((id) => [id, recTool(id, log, busy)])) as unknown as ToolRegistry;
  const toolContext: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch: (a: CoreAction) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const ctl = createCanvasInputController({
    store,
    dispatch,
    tools,
    toolContext,
    metrics: () => metrics,
    capturePointer: () => undefined,
    releasePointer: () => undefined,
    setCursor: () => undefined,
    isInModal: () => false,
  });
  return { store, log, ctl, dispatch };
}

const pe = (x: number, y: number, o: Partial<{ button: number; alt: boolean; shift: boolean; ctrl: boolean; id: number }> = {}) => ({
  pointerId: o.id ?? 1,
  button: o.button ?? 0,
  clientX: x,
  clientY: y,
  altKey: o.alt ?? false,
  ctrlKey: o.ctrl ?? false,
  metaKey: false,
  shiftKey: o.shift ?? false,
  preventDefault: () => undefined,
});

describe('B16 입력 → 화소 좌표(무작위)', () => {
  it('pixelToClient로 얻은 화소 중심을 누르면 그 화소가 도구에 간다: 배치·비율(1, 1.25, 1.5, 2, 3)·줌·팬 무작위 400회', () => {
    const r = rng(20261014);
    const ratios = [1, 1.25, 1.5, 2, 3];
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const ratio = ratios[Math.floor(r() * ratios.length)] ?? 1;
      const cssW = 200 + Math.floor(r() * 600);
      const cssH = 150 + Math.floor(r() * 450);
      const m: CanvasMetrics = {
        left: Math.round(r() * 300 * 4) / 4,
        top: Math.round(r() * 300 * 4) / 4,
        cssWidth: cssW,
        cssHeight: cssH,
        deviceWidth: Math.round(cssW * ratio),
        deviceHeight: Math.round(cssH * ratio),
      };
      const w = 8 + Math.floor(r() * 57);
      const h = 8 + Math.floor(r() * 57);
      const zoom = ZOOM_LEVELS[Math.floor(r() * ZOOM_LEVELS.length)] ?? 8;
      const panX = Math.floor(r() * 200) - 100;
      const panY = Math.floor(r() * 200) - 100;
      const t = rig(w, h, m);
      t.dispatch({ type: 'view.set', patch: { zoom, panX, panY } });
      const x = Math.floor(r() * w);
      const y = Math.floor(r() * h);
      const s = t.store.getState();
      const c = viewportApi.pixelToClient(x, y, viewportApi.layout(s.view, w, h, m), m);
      t.ctl.pointerDown(pe(c.x, c.y));
      t.ctl.pointerUp(pe(c.x, c.y));
      expect(t.log, JSON.stringify({ m, w, h, zoom, panX, panY, x, y })).toEqual([`pen.down ${x},${y}`, `pen.up ${x},${y}`]);
      expect(t.store.getState().hover).toEqual({ x, y });
      n++;
    }
    expect(n).toBe(400);
  });

  it('화소 경계에서 0.5 css px 안쪽: 오른쪽은 그 화소, 왼쪽은 이전 화소이고 hover와 도구 입력이 같다(zoom ≥ 8, 비율 1·1.5·2)', () => {
    for (const ratio of [1, 1.5, 2]) {
      for (const zoom of [8, 12, 16]) {
        const m: CanvasMetrics = { left: 37, top: 53, cssWidth: 400, cssHeight: 300, deviceWidth: 400 * ratio, deviceHeight: 300 * ratio };
        for (const bx of [1, 5, 16, 31]) {
          const t = rig(32, 32, m);
          t.dispatch({ type: 'view.set', patch: { zoom } });
          const l = viewportApi.layout(t.store.getState().view, 32, 32, m);
          // 경계(장치 좌표 origin + bx*zoom)를 클라이언트 좌표로: 손으로 쓴 식
          const bClient = m.left + ((l.originX + bx * zoom) * m.cssWidth) / m.deviceWidth;
          const yClient = m.top + ((l.originY + 7 * zoom + zoom / 2) * m.cssHeight) / m.deviceHeight;
          for (const [dx, expectX] of [
            [0.5, bx],
            [-0.5, bx - 1],
          ] as const) {
            t.log.length = 0;
            t.ctl.pointerMove(pe(bClient + dx, yClient, { button: -1 }));
            const hover = t.store.getState().hover;
            t.ctl.pointerDown(pe(bClient + dx, yClient));
            t.ctl.pointerUp(pe(bClient + dx, yClient));
            const tag = JSON.stringify({ ratio, zoom, bx, dx });
            expect(hover, tag).toEqual({ x: expectX, y: 7 });
            expect(t.log, tag).toEqual([`pen.down ${expectX},7`, `pen.up ${expectX},7`]);
          }
        }
      }
    }
  });
});

describe('keymap: key 속성 비접근과 수용 기준 표', () => {
  const ev = (code: string, mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {}) =>
    new Proxy(
      { code, ctrlKey: mods.ctrl ?? false, metaKey: mods.meta ?? false, shiftKey: mods.shift ?? false, altKey: mods.alt ?? false, key: 'x' },
      {
        get(t, p, rcv) {
          if (p === 'key') throw new Error('match가 key를 읽었다');
          return Reflect.get(t, p, rcv);
        },
      },
    );

  it('DEFAULT_KEYMAP의 모든 항목과 수정 키 16조합 × code 목록에서 match가 key를 읽지 않는다', () => {
    const codes = [...new Set(DEFAULT_KEYMAP.map((b) => b.code)), 'KeyQ', 'Digit1', 'Space'];
    for (const code of codes) {
      for (let bits = 0; bits < 16; bits++) {
        const e = ev(code, { ctrl: (bits & 1) !== 0, meta: (bits & 2) !== 0, shift: (bits & 4) !== 0, alt: (bits & 8) !== 0 });
        expect(() => keymapApi.match(e, DEFAULT_KEYMAP)).not.toThrow();
      }
    }
  });

  it('수용 기준 2·3·4·14의 기대값(검증 담당이 따로 적음)', () => {
    const t = (code: string, mods: Parameters<typeof ev>[1] = {}) => keymapApi.match(ev(code, mods), DEFAULT_KEYMAP)?.action ?? null;
    expect(t('KeyB')).toEqual({ type: 'tool.select', tool: 'pen' });
    expect(t('KeyU')).toEqual({ type: 'tool.select', tool: 'rect' });
    expect(t('KeyU', { shift: true })).toEqual({ type: 'tool.select', tool: 'ellipse' });
    expect(t('KeyZ', { ctrl: true })).toEqual({ type: 'edit.undo' });
    expect(t('KeyZ', { meta: true, shift: true })).toEqual({ type: 'edit.redo' });
    expect(t('KeyZ', { ctrl: true, shift: true })).toEqual({ type: 'edit.redo' });
    expect(t('KeyY', { ctrl: true })).toEqual({ type: 'edit.redo' });
    for (const c of ['Comma', 'ArrowLeft']) expect(t(c)).toEqual({ type: 'frame.prev' });
    for (const c of ['Period', 'ArrowRight']) expect(t(c)).toEqual({ type: 'frame.next' });
    expect(t('Enter')).toEqual({ type: 'preview.togglePlay' });
    expect(t('KeyX')).toEqual({ type: 'color.swap' });
    expect(t('Equal')).toEqual({ type: 'view.zoomIn' });
    expect(t('Equal', { shift: true })).toEqual({ type: 'view.zoomIn' });
    expect(t('NumpadAdd')).toEqual({ type: 'view.zoomIn' });
    expect(t('Minus')).toEqual({ type: 'view.zoomOut' });
    expect(t('KeyS', { ctrl: true })).toEqual({ type: 'file.save' });
    expect(t('KeyS', { meta: true })).toEqual({ type: 'file.save' });
    expect(t('KeyZ')).toBeNull();
    expect(t('KeyN', { alt: true })).toEqual({ type: 'frame.duplicate' });
    expect(t('KeyN', { shift: true })).toEqual({ type: 'layer.add' });
    expect(t('KeyN')).toBeNull();
    // Alt+Shift+N, Ctrl+Alt+N는 표에 없다
    expect(t('KeyN', { alt: true, shift: true })).toBeNull();
    expect(keymapApi.findConflicts(DEFAULT_KEYMAP)).toEqual([]);
  });

  it('findConflicts는 생략한 수정 키와 false로 적은 수정 키를 같은 조합으로 본다', () => {
    const out = keymapApi.findConflicts([
      { code: 'KeyB', action: { type: 'tool.select', tool: 'pen' }, label: 'a' },
      { code: 'KeyB', shift: false, ctrl: false, action: { type: 'color.swap' }, label: 'b' },
    ]);
    expect(out).toHaveLength(1);
  });

  it('pointerTool: 수용 기준 13 기대값', () => {
    const a = { alt: true, ctrl: false, shift: false };
    expect(canvasInputApi.pointerTool('pen', a)).toBe('eyedropper');
    expect(canvasInputApi.pointerTool('rect', a)).toBe('eyedropper');
    expect(canvasInputApi.pointerTool('select', a)).toBe('select');
    expect(canvasInputApi.pointerTool('move', a)).toBe('move');
    expect(canvasInputApi.pointerTool('pen', { alt: true, ctrl: false, shift: true })).toBe('pen');
    expect(canvasInputApi.pointerTool('pen', { alt: true, ctrl: true, shift: false })).toBe('pen');
  });
});

describe('관찰: 경계 사례', () => {
  it('도구가 down 뒤에도 isBusy false를 돌려주면(숨긴 레이어 등) Esc는 획을 취소하고 단축키로 가지 않는다', () => {
    const m: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };
    const t = rig(32, 32, m, false);
    t.dispatch({ type: 'selection.set', rect: { x: 0, y: 0, w: 2, h: 2 } });
    const keydown = createKeydownHandler(t.dispatch, DEFAULT_KEYMAP, () => t.ctl.isBusy());
    t.ctl.pointerDown(pe(200, 150));
    const esc = { code: 'Escape', key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, repeat: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    t.ctl.keyDown(esc);
    keydown(esc);
    // origin (72,22): ((200-72)/8, (150-22)/8) = (16,16)
    expect(t.log).toEqual(['pen.down 16,16', 'pen.cancel']);
    expect(t.store.getState().selection).toEqual({ x: 0, y: 0, w: 2, h: 2 });
  });

  it('문서 교체(replace) 뒤 hover를 새 문서 기준으로 다시 계산한다', async () => {
    const m: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };
    const t = rig(32, 32, m);
    // 32×32 zoom 8: origin (72, 22). 클라이언트 (200,150) → ((200-72)/8, (150-22)/8) = (16, 16)
    t.ctl.pointerMove(pe(200, 150, { button: -1 }));
    expect(t.store.getState().hover).toEqual({ x: 16, y: 16 });
    t.store.replaceDocument(documentApi.create({ width: 16, height: 16 }));
    expect(t.store.getState().hover).toBeNull();
    await Promise.resolve();
    // 16×16 zoom 8: origin (136, 86). (200-136)/8 = 8, (150-86)/8 = 8
    expect(t.store.getState().hover).toEqual({ x: 8, y: 8 });
  });
});
