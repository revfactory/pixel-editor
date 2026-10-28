// ui-input 항목 테스트: 단축키 표 판정(keymap.ts)과 캔버스 포인터 입력(canvas-input.ts).
// Vitest 환경이 node라 DOM이 없다. DOM 연결(attach)은 얇은 이벤트 연결이라 브라우저에서 확인하고,
// 판단 로직은 createKeydownHandler·createCanvasInputController에 가짜 이벤트를 넣어 검사한다.
// 저장소·액션은 앞 웨이브의 실제 구현(storeApi, actionsApi)을 쓴다. 도구는 아직 없는 W2 구현 대신
// 트랜잭션으로 한 화소씩 칠하는 시험용 도구를 쓴다(아래 makeTools). 기대 좌표·격자는 손으로 계산해 적었다.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { actionsApi } from '../core/actions';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import { FILE_ACTION_TYPES, ZOOM_LEVELS } from '../core/types';
import type { Action, ActionResult, CoreAction, EditorStore, FileAction, PixelBuffer, RGBA, ToolId, Transaction } from '../core/types';
import type { CanvasMetrics } from '../render/types';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../tools/types';
import {
  WHEEL_BURST_GAP_MS,
  WHEEL_STEP_DELTA,
  canvasInputApi,
  createCanvasInputController,
  createWheelZoomGate,
} from './canvas-input';
import type { CanvasInputController } from './canvas-input';
import { createKeydownHandler, keymapApi } from './keymap';
import { DEFAULT_KEYMAP } from './types';
import type { Dispatch, KeyBinding } from './types';

// ─────────────────────────────────────────────────────────────
// 가짜 이벤트
// ─────────────────────────────────────────────────────────────

const BODY = { tagName: 'BODY' };
const TEXT_INPUT = { tagName: 'INPUT', type: 'text', isContentEditable: false };

interface KeyOpts {
  readonly key?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly target?: unknown;
  readonly repeat?: boolean;
}

function keyEvent(code: string, o: KeyOpts = {}) {
  return {
    code,
    key: o.key ?? '',
    ctrlKey: o.ctrl ?? false,
    metaKey: o.meta ?? false,
    shiftKey: o.shift ?? false,
    altKey: o.alt ?? false,
    target: o.target ?? BODY,
    repeat: o.repeat ?? false,
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true;
    },
  };
}

interface PointerOpts {
  readonly button?: number;
  readonly id?: number;
  readonly alt?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

function pointerEvent(clientX: number, clientY: number, o: PointerOpts = {}) {
  return {
    pointerId: o.id ?? 1,
    button: o.button ?? 0,
    clientX,
    clientY,
    altKey: o.alt ?? false,
    ctrlKey: o.ctrl ?? false,
    metaKey: o.meta ?? false,
    shiftKey: o.shift ?? false,
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true;
    },
  };
}

function wheelEvent(deltaY: number, clientX: number, clientY: number, timeStamp: number, deltaMode = 0) {
  return {
    deltaY,
    deltaMode,
    clientX,
    clientY,
    timeStamp,
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true;
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 저장소·디스패처·시험용 도구
// ─────────────────────────────────────────────────────────────

function isFileAction(a: Action): a is FileAction {
  return FILE_ACTION_TYPES.some((t) => t === a.type);
}

interface Harness {
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
  /** dispatch로 들어온 모든 액션 */
  readonly actions: Action[];
}

function makeHarness(width = 32, height = 32): Harness {
  const store = storeApi.create(documentApi.create({ width, height }));
  const actions: Action[] = [];
  const dispatch = (a: Action): ActionResult => {
    actions.push(a);
    // 파일 액션은 이 테스트 범위 밖이다(브라우저 파일 API가 필요하다)
    if (isFileAction(a)) return { ok: false, message: '테스트에서 파일 액션은 실행하지 않는다' };
    return actionsApi.apply(store, a);
  };
  return { store, dispatch, actions };
}

function activeCel(store: EditorStore): PixelBuffer {
  const s = store.getState();
  return documentApi.celAt(s.doc, documentApi.layerIndex(s.doc, s.activeLayerId), s.activeFrame);
}

function setPixel(buf: PixelBuffer, x: number, y: number, c: RGBA): void {
  const i = (y * buf.width + x) * 4;
  buf.data[i] = c.r;
  buf.data[i + 1] = c.g;
  buf.data[i + 2] = c.b;
  buf.data[i + 3] = c.a;
}

function pixelOf(buf: PixelBuffer, x: number, y: number): number[] {
  const i = (y * buf.width + x) * 4;
  return Array.from(buf.data.subarray(i, i + 4));
}

/** 알파가 0이 아닌 화소 좌표 목록('x,y', 행 우선) */
function opaquePoints(buf: PixelBuffer): string[] {
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    for (let x = 0; x < buf.width; x++) {
      if ((buf.data[(y * buf.width + x) * 4 + 3] ?? 0) !== 0) out.push(`${x},${y}`);
    }
  }
  return out;
}

/** 셀을 ASCII 격자로. '.' 투명, 'K' #080808, 'W' #f8f8f8, 'R' #f80808, '?' 그 밖 */
function toRows(buf: PixelBuffer): string[] {
  const rows: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const [r, g, b, a] = pixelOf(buf, x, y);
      if (a === 0) line += '.';
      else if (r === 0x08 && g === 0x08 && b === 0x08 && a === 255) line += 'K';
      else if (r === 0xf8 && g === 0xf8 && b === 0xf8 && a === 255) line += 'W';
      else if (r === 0xf8 && g === 0x08 && b === 0x08 && a === 255) line += 'R';
      else line += '?';
    }
    rows.push(line);
  }
  return rows;
}

const RED: RGBA = { r: 0xf8, g: 0x08, b: 0x08, a: 255 };

/**
 * 시험용 도구. down에서 트랜잭션을 열고 down·move·up 위치의 화소 하나를 칠한다(왼쪽 버튼 주 색, 오른쪽 버튼 보조 색).
 * 호출은 calls에 '도구.동작 x,y' 형식으로 남긴다. 실제 도구(W2)의 획 규칙(트랜잭션 하나 = 실행 취소 한 단계)을 따른다
 */
function paintTool(id: ToolId, calls: string[], paints: boolean): Tool {
  let tx: Transaction | null = null;
  const paint = (ctx: ToolContext, p: PointerInput): void => {
    if (!paints || tx === null || !tx.isActive()) return;
    const s = ctx.getState();
    if (p.x < 0 || p.y < 0 || p.x >= s.doc.width || p.y >= s.doc.height) return;
    const frame = s.doc.frames[s.activeFrame];
    if (frame === undefined) return;
    setPixel(tx.cel(s.activeLayerId, frame.id), p.x, p.y, p.button === 2 ? s.secondary : s.primary);
    ctx.invalidate();
  };
  return {
    id,
    cursor: `cursor-${id}`,
    down(ctx, p) {
      calls.push(`${id}.down ${p.x},${p.y} b${p.button}${p.alt ? ' alt' : ''}${p.shift ? ' shift' : ''}`);
      tx = ctx.history.beginTransaction(id);
      paint(ctx, p);
    },
    move(ctx, p) {
      calls.push(`${id}.move ${p.x},${p.y}`);
      paint(ctx, p);
    },
    up(ctx, p) {
      calls.push(`${id}.up ${p.x},${p.y}`);
      paint(ctx, p);
      tx?.commit();
      tx = null;
    },
    cancel() {
      calls.push(`${id}.cancel`);
      tx?.cancel();
      tx = null;
    },
    isBusy: () => tx !== null,
    footprint: (_s, p) => [p],
  };
}

/** 시험용 스포이트: down 위치의 셀 색을 주 색으로 정한다. 화소는 바꾸지 않는다 */
function pickTool(calls: string[]): Tool {
  let busy = false;
  return {
    id: 'eyedropper',
    cursor: 'cursor-eyedropper',
    down(ctx, p) {
      calls.push(`eyedropper.down ${p.x},${p.y} b${p.button}${p.alt ? ' alt' : ''}`);
      busy = true;
      const s = ctx.getState();
      const frame = s.doc.frames[s.activeFrame];
      if (frame === undefined) return;
      const buf = documentApi.getCel(s.doc, s.activeLayerId, frame.id);
      const [r = 0, g = 0, b = 0, a = 0] = pixelOf(buf, p.x, p.y);
      ctx.dispatch({ type: 'color.setPrimary', color: { r, g, b, a } });
    },
    move(_ctx, p) {
      calls.push(`eyedropper.move ${p.x},${p.y}`);
    },
    up(_ctx, p) {
      calls.push(`eyedropper.up ${p.x},${p.y}`);
      busy = false;
    },
    cancel() {
      calls.push('eyedropper.cancel');
      busy = false;
    },
    isBusy: () => busy,
    footprint: (_s, p) => [p],
  };
}

function makeTools(calls: string[]): ToolRegistry {
  return {
    pen: paintTool('pen', calls, true),
    eraser: paintTool('eraser', calls, true),
    fill: paintTool('fill', calls, true),
    eyedropper: pickTool(calls),
    line: paintTool('line', calls, true),
    rect: paintTool('rect', calls, true),
    ellipse: paintTool('ellipse', calls, true),
    select: paintTool('select', calls, false),
    move: paintTool('move', calls, false),
  };
}

/** css 400×300, device 800×600(비율 2), 캔버스 왼쪽 위 클라이언트 좌표 (10, 20) */
const METRICS: CanvasMetrics = { left: 10, top: 20, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };

interface CanvasRig extends Harness {
  readonly ctl: CanvasInputController;
  readonly calls: string[];
  readonly captured: Set<number>;
  cursor(): string;
  /** 단축키 처리기(버블 단계). isBusy는 캔버스 입력의 isBusy */
  readonly keydown: ReturnType<typeof createKeydownHandler>;
}

function makeRig(width = 32, height = 32, metrics: CanvasMetrics = METRICS): CanvasRig {
  const h = makeHarness(width, height);
  const calls: string[] = [];
  const captured = new Set<number>();
  let cursor = '';
  const toolContext: ToolContext = {
    getState: () => h.store.getState(),
    get history() {
      return h.store.history;
    },
    dispatch: (a: CoreAction) => actionsApi.apply(h.store, a),
    invalidate: () => h.store.notifyLivePixels(),
  };
  const ctl = createCanvasInputController({
    store: h.store,
    dispatch: h.dispatch,
    tools: makeTools(calls),
    toolContext,
    metrics: () => metrics,
    capturePointer: (id) => {
      captured.add(id);
    },
    releasePointer: (id) => {
      captured.delete(id);
    },
    setCursor: (c) => {
      cursor = c;
    },
    isInModal: () => false,
  });
  const keydown = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => ctl.isBusy());
  return { ...h, ctl, calls, captured, cursor: () => cursor, keydown };
}

/** 누르고 바로 떼기 */
function click(rig: CanvasRig, x: number, y: number, o: PointerOpts = {}): void {
  rig.ctl.pointerDown(pointerEvent(x, y, o));
  rig.ctl.pointerUp(pointerEvent(x, y, o));
}

function countType(actions: readonly Action[], type: Action['type']): number {
  return actions.filter((a) => a.type === type).length;
}

// 32×32 문서, zoom 8, pan 0, METRICS일 때 layout origin = (272, 172)(장치 화소).
// 화소 (x, y) 중심의 클라이언트 좌표 = (10 + (272 + 8x + 4)/2, 20 + (172 + 8y + 4)/2) = (148 + 4x, 108 + 4y)
const CENTER_0_0 = { x: 148, y: 108 };
const CENTER_31_31 = { x: 272, y: 232 };
const CENTER_15_7 = { x: 208, y: 136 };

// ─────────────────────────────────────────────────────────────
// keymap
// ─────────────────────────────────────────────────────────────

describe('keymapApi.findConflicts', () => {
  it('findConflicts(DEFAULT_KEYMAP)은 []다', () => {
    expect(keymapApi.findConflicts(DEFAULT_KEYMAP)).toEqual([]);
  });

  it('같은 code·수정 키 조합이 두 번 나오면 그 조합 설명 하나를 돌려준다', () => {
    const table: KeyBinding[] = [
      { code: 'KeyB', action: { type: 'tool.select', tool: 'pen' }, label: '펜' },
      { code: 'KeyB', shift: true, action: { type: 'tool.select', tool: 'eraser' }, label: '지우개' },
      { code: 'KeyB', action: { type: 'color.swap' }, label: '색 바꾸기' },
    ];
    const out = keymapApi.findConflicts(table);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('KeyB');
    expect(out[0]).toContain('펜');
    expect(out[0]).toContain('색 바꾸기');
    expect(out[0]).not.toContain('지우개');
  });
});

describe('keymapApi.match', () => {
  const m = (e: ReturnType<typeof keyEvent>) => keymapApi.match(e, DEFAULT_KEYMAP)?.action ?? null;

  it('match는 KeyB→펜, KeyU→사각형, Shift+KeyU→타원, Ctrl+KeyZ→edit.undo, Meta+Shift+KeyZ→edit.redo, Ctrl+KeyY→edit.redo, Comma·ArrowLeft→frame.prev, Period·ArrowRight→frame.next, Enter→preview.togglePlay, KeyX→color.swap, Equal·Shift+Equal·NumpadAdd→view.zoomIn, Minus→view.zoomOut, Ctrl+KeyS→file.save를 돌려준다', () => {
    const cases: [ReturnType<typeof keyEvent>, Action][] = [
      [keyEvent('KeyB', { key: 'b' }), { type: 'tool.select', tool: 'pen' }],
      [keyEvent('KeyU', { key: 'u' }), { type: 'tool.select', tool: 'rect' }],
      [keyEvent('KeyU', { key: 'U', shift: true }), { type: 'tool.select', tool: 'ellipse' }],
      [keyEvent('KeyZ', { key: 'z', ctrl: true }), { type: 'edit.undo' }],
      [keyEvent('KeyZ', { key: 'z', meta: true, shift: true }), { type: 'edit.redo' }],
      [keyEvent('KeyY', { key: 'y', ctrl: true }), { type: 'edit.redo' }],
      [keyEvent('Comma', { key: ',' }), { type: 'frame.prev' }],
      [keyEvent('ArrowLeft', { key: 'ArrowLeft' }), { type: 'frame.prev' }],
      [keyEvent('Period', { key: '.' }), { type: 'frame.next' }],
      [keyEvent('ArrowRight', { key: 'ArrowRight' }), { type: 'frame.next' }],
      [keyEvent('Enter', { key: 'Enter' }), { type: 'preview.togglePlay' }],
      [keyEvent('KeyX', { key: 'x' }), { type: 'color.swap' }],
      [keyEvent('Equal', { key: '=' }), { type: 'view.zoomIn' }],
      [keyEvent('Equal', { key: '+', shift: true }), { type: 'view.zoomIn' }],
      [keyEvent('NumpadAdd', { key: '+' }), { type: 'view.zoomIn' }],
      [keyEvent('Minus', { key: '-' }), { type: 'view.zoomOut' }],
      [keyEvent('KeyS', { key: 's', ctrl: true }), { type: 'file.save' }],
    ];
    for (const [e, action] of cases) {
      expect(m(e), `${e.code} ctrl=${e.ctrlKey} meta=${e.metaKey} shift=${e.shiftKey}`).toEqual(action);
    }
  });

  it("key가 'ㅠ'이고 code가 'KeyB'인 이벤트(한글 입력 상태)도 펜으로 맞춘다", () => {
    expect(m(keyEvent('KeyB', { key: 'ㅠ' }))).toEqual({ type: 'tool.select', tool: 'pen' });
    // 한글 입력 상태의 다른 키도 같다: 'ㄷ'(KeyE) → 지우개
    expect(m(keyEvent('KeyE', { key: 'ㄷ' }))).toEqual({ type: 'tool.select', tool: 'eraser' });
  });

  it('Ctrl 없이 KeyZ만 누른 이벤트는 어느 항목과도 맞지 않는다', () => {
    expect(keymapApi.match(keyEvent('KeyZ', { key: 'z' }), DEFAULT_KEYMAP)).toBeNull();
    // 수정 키를 더 누른 조합도 표에 없으면 맞지 않는다(생략한 수정 키는 "누르지 않음")
    expect(keymapApi.match(keyEvent('KeyB', { key: 'b', ctrl: true }), DEFAULT_KEYMAP)).toBeNull();
    expect(keymapApi.match(keyEvent('KeyZ', { key: 'z', ctrl: true, alt: true }), DEFAULT_KEYMAP)).toBeNull();
  });

  it("code 'KeyN'·altKey true·key '˜'(macOS Option+N) 이벤트는 frame.duplicate로, code 'KeyN'·shiftKey true·key 'N'은 layer.add로 맞추고, 수정 키 없이 code 'KeyN'만 누른 이벤트는 맞는 항목이 없다", () => {
    expect(m(keyEvent('KeyN', { key: '˜', alt: true }))).toEqual({ type: 'frame.duplicate' });
    expect(m(keyEvent('KeyN', { key: 'N', shift: true }))).toEqual({ type: 'layer.add' });
    expect(keymapApi.match(keyEvent('KeyN', { key: 'n' }), DEFAULT_KEYMAP)).toBeNull();
  });

  it('match는 이벤트의 key 속성을 읽지 않는다(읽은 횟수를 세는 이벤트로 확인)', () => {
    let keyReads = 0;
    const e = {
      code: 'KeyB',
      get key(): string {
        keyReads += 1;
        return 'ㅠ';
      },
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(keymapApi.match(e, DEFAULT_KEYMAP)?.action).toEqual({ type: 'tool.select', tool: 'pen' });
    expect(keymapApi.match({ ...e, code: 'KeyQ' }, DEFAULT_KEYMAP)).toBeNull();
    expect(keyReads).toBe(1); // 위 스프레드({ ...e })가 한 번 읽은 것뿐이다
  });

  it('keymap.ts의 match 구현(주석 제외)은 이벤트의 key 속성을 읽지 않는다(코드 확인)', () => {
    const src = readFileSync(fileURLToPath(new URL('./keymap.ts', import.meta.url)), 'utf8');
    const start = src.indexOf('function match(');
    expect(start).toBeGreaterThanOrEqual(0);
    // 여는 중괄호부터 짝이 맞는 닫는 중괄호까지를 함수 본문으로 잘라 낸다
    const open = src.indexOf('{', src.indexOf(')', start));
    let depth = 0;
    let end = open;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const body = src
      .slice(start, end + 1)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(body.length).toBeGreaterThan(50);
    expect(body).toContain('.code');
    expect(body).not.toMatch(/\.\s*key\b/);
    expect(body).not.toMatch(/\[\s*['"`]key['"`]\s*\]/);
    expect(body).not.toMatch(/\{[^}]*\bkey\b[^}]*\}\s*=/);
  });
});

describe('keymapApi.isTextInputTarget', () => {
  it('isTextInputTarget은 INPUT(text·number·range), TEXTAREA, SELECT, contentEditable에 true, BUTTON·CANVAS·INPUT(checkbox)에 false다', () => {
    const yes = [
      { tagName: 'INPUT', type: 'text' },
      { tagName: 'INPUT', type: 'number' },
      { tagName: 'INPUT', type: 'range' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT', type: 'select-one' },
      { tagName: 'DIV', isContentEditable: true },
    ];
    const no = [{ tagName: 'BUTTON', type: 'submit' }, { tagName: 'CANVAS' }, { tagName: 'INPUT', type: 'checkbox' }];
    for (const t of yes) expect(keymapApi.isTextInputTarget(t), JSON.stringify(t)).toBe(true);
    for (const t of no) expect(keymapApi.isTextInputTarget(t), JSON.stringify(t)).toBe(false);
  });

  it('type이 없는 INPUT은 text로 보고, 버튼형 INPUT(radio·color·file 등)과 대상 없음(null)은 false다', () => {
    expect(keymapApi.isTextInputTarget({ tagName: 'INPUT' })).toBe(true);
    expect(keymapApi.isTextInputTarget({ tagName: 'input', type: 'search' })).toBe(true);
    for (const type of ['button', 'radio', 'submit', 'reset', 'color', 'file']) {
      expect(keymapApi.isTextInputTarget({ tagName: 'INPUT', type }), type).toBe(false);
    }
    expect(keymapApi.isTextInputTarget(null)).toBe(false);
    expect(keymapApi.isTextInputTarget({ tagName: 'BODY' })).toBe(false);
  });
});

describe('keydown 처리기(keymapApi.attach가 붙이는 함수)', () => {
  it("(브라우저) 텍스트 입력칸에 'b'를 입력해도 도구가 바뀌지 않는다: 입력칸이 대상인 keydown은 dispatch하지 않고 기본 동작도 막지 않는다", () => {
    const h = makeHarness();
    h.store.set({ tool: 'rect' });
    const handler = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => false);
    const e = keyEvent('KeyB', { key: 'b', target: TEXT_INPUT });
    handler(e);
    expect(h.store.getState().tool).toBe('rect');
    expect(h.actions).toEqual([]);
    expect(e.defaultPrevented).toBe(false);
    // 같은 키를 입력칸 밖에서 누르면 펜이 된다
    const e2 = keyEvent('KeyB', { key: 'ㅠ' });
    handler(e2);
    expect(h.store.getState().tool).toBe('pen');
    expect(e2.defaultPrevented).toBe(true);
  });

  it('contentEditable 요소와 SELECT가 대상이어도 단축키를 처리하지 않는다', () => {
    const h = makeHarness();
    const handler = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => false);
    handler(keyEvent('ArrowRight', { target: { tagName: 'SELECT', type: 'select-one' } }));
    handler(keyEvent('KeyX', { target: { tagName: 'DIV', isContentEditable: true } }));
    expect(h.actions).toEqual([]);
  });

  it('이미 처리된 이벤트(defaultPrevented)와 isBusy()가 true일 때는 무시한다', () => {
    const h = makeHarness();
    let busy = true;
    const handler = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => busy);
    handler(keyEvent('KeyE'));
    expect(h.actions).toEqual([]);
    busy = false;
    const prevented = keyEvent('KeyE');
    prevented.preventDefault();
    handler(prevented);
    expect(h.actions).toEqual([]);
    handler(keyEvent('KeyE'));
    expect(h.actions).toEqual([{ type: 'tool.select', tool: 'eraser' }]);
  });

  it('(브라우저) Alt를 누른 채 N을 누르면 프레임이 복제되고 state.tool은 그대로다: Option+N 이벤트를 처리기에 넣으면 프레임이 2개가 되고 도구는 펜이다', () => {
    const h = makeHarness();
    const handler = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => false);
    const e = keyEvent('KeyN', { key: '˜', alt: true });
    handler(e);
    const s = h.store.getState();
    expect(s.doc.frames).toHaveLength(2);
    expect(s.activeFrame).toBe(1);
    expect(s.tool).toBe('pen');
    expect(e.defaultPrevented).toBe(true);
  });

  it('키를 누르고 있을 때의 반복 입력은 프레임 이동·줌·실행 취소만 다시 실행하고 새 레이어는 한 번만 만든다', () => {
    const h = makeHarness();
    const handler = createKeydownHandler(h.dispatch, DEFAULT_KEYMAP, () => false);
    handler(keyEvent('KeyN', { shift: true }));
    const repeated = keyEvent('KeyN', { shift: true, repeat: true });
    handler(repeated);
    handler(keyEvent('KeyN', { shift: true, repeat: true }));
    expect(h.store.getState().doc.layers).toHaveLength(2);
    expect(repeated.defaultPrevented).toBe(true);

    handler(keyEvent('KeyN', { alt: true }));
    handler(keyEvent('KeyN', { alt: true }));
    expect(h.store.getState().doc.frames).toHaveLength(3);
    expect(h.store.getState().activeFrame).toBe(2);
    handler(keyEvent('ArrowLeft'));
    handler(keyEvent('ArrowLeft', { repeat: true }));
    expect(h.store.getState().activeFrame).toBe(0);
  });

  it('dispatch가 거부된 Promise를 돌려줘도 처리기는 예외를 내지 않고 콘솔에 남긴다', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = createKeydownHandler(() => Promise.reject(new Error('저장 실패')), DEFAULT_KEYMAP, () => false);
    expect(() => handler(keyEvent('KeyS', { ctrl: true }))).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

// ─────────────────────────────────────────────────────────────
// canvas-input: 순수 판정
// ─────────────────────────────────────────────────────────────

describe('canvasInputApi.pointerTool', () => {
  it("pointerTool('pen', {alt:true, ctrl:false, shift:false})와 pointerTool('rect', 같은 값)은 'eyedropper', pointerTool('select', 같은 값)과 pointerTool('move', 같은 값)은 각각 그대로, pointerTool('pen', {alt:true, ctrl:false, shift:true})와 pointerTool('pen', {alt:true, ctrl:true, shift:false})는 'pen'이다", () => {
    const altOnly = { alt: true, ctrl: false, shift: false };
    expect(canvasInputApi.pointerTool('pen', altOnly)).toBe('eyedropper');
    expect(canvasInputApi.pointerTool('rect', altOnly)).toBe('eyedropper');
    expect(canvasInputApi.pointerTool('select', altOnly)).toBe('select');
    expect(canvasInputApi.pointerTool('move', altOnly)).toBe('move');
    expect(canvasInputApi.pointerTool('pen', { alt: true, ctrl: false, shift: true })).toBe('pen');
    expect(canvasInputApi.pointerTool('pen', { alt: true, ctrl: true, shift: false })).toBe('pen');
  });

  it('Alt 없이 누르면 어느 도구든 그대로이고, ALT_EYEDROPPER_TOOLS 여섯 도구는 Alt만 누르면 스포이트가 된다', () => {
    const none = { alt: false, ctrl: false, shift: false };
    const all: ToolId[] = ['pen', 'eraser', 'fill', 'eyedropper', 'line', 'rect', 'ellipse', 'select', 'move'];
    for (const t of all) expect(canvasInputApi.pointerTool(t, none)).toBe(t);
    const altOnly = { alt: true, ctrl: false, shift: false };
    const mapped = all.map((t) => canvasInputApi.pointerTool(t, altOnly));
    expect(mapped).toEqual(['eyedropper', 'eyedropper', 'eyedropper', 'eyedropper', 'eyedropper', 'eyedropper', 'eyedropper', 'select', 'move']);
  });
});

describe('휠 줌 판정(createWheelZoomGate)', () => {
  it('새 조작의 첫 이벤트는 바로 한 단계, 이어지는 작은 이동량(트랙패드)은 100씩 모아 한 단계로 바꾼다', () => {
    expect(WHEEL_STEP_DELTA).toBe(100);
    expect(WHEEL_BURST_GAP_MS).toBe(150);
    const gate = createWheelZoomGate();
    // 16ms 간격, deltaY -2인 이벤트 101개: 첫 이벤트 1단계 + 이후 2×50=100마다 1단계 → 3단계
    let steps = 0;
    for (let i = 0; i <= 100; i++) {
      const d = gate(-2, 0, i * 16);
      expect(d === 0 || d === 1).toBe(true);
      if (d !== 0) steps += 1;
    }
    expect(steps).toBe(3);
  });

  it('간격이 150ms를 넘는 마우스 휠 칸(macOS의 작은 deltaY 4 포함)은 칸마다 한 단계, 방향이 바뀌면 바로 한 단계, deltaY 0은 움직이지 않는다', () => {
    const gate = createWheelZoomGate();
    expect(gate(-4, 0, 0)).toBe(1);
    expect(gate(-4, 0, 200)).toBe(1);
    expect(gate(-4, 0, 400)).toBe(1);
    expect(gate(4, 0, 420)).toBe(-1);
    expect(gate(0, 0, 430)).toBe(0);
    // Windows 마우스 한 칸(100)을 빠르게 연달아 돌리면 칸마다 한 단계
    expect(gate(100, 0, 440)).toBe(-1);
    expect(gate(100, 0, 460)).toBe(-1);
    // 줄 단위(deltaMode 1) 3줄 = 48px: 새 조작 첫 이벤트는 한 단계, 이어지는 48px는 모자라 그대로
    expect(gate(-3, 1, 1000)).toBe(1);
    expect(gate(-3, 1, 1010)).toBe(0);
    expect(gate(-3, 1, 1020)).toBe(0);
    expect(gate(-3, 1, 1030)).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────
// canvas-input: 포인터 입력
// ─────────────────────────────────────────────────────────────

describe('캔버스 포인터 → 화소 좌표', () => {
  it('(브라우저) zoom 8 이상에서 __pxe.pixelToClient로 얻은 (0,0)·(31,31)·(15,7) 화소 중심을 클릭하면 그 화소만 바뀌고 주변 8화소는 그대로다: zoom 8, pan 0, CSS 대 장치 비율 2', () => {
    const cases: [{ x: number; y: number }, string][] = [
      [CENTER_0_0, '0,0'],
      [CENTER_31_31, '31,31'],
      [CENTER_15_7, '15,7'],
    ];
    for (const [c, expected] of cases) {
      const rig = makeRig();
      click(rig, c.x, c.y);
      expect(opaquePoints(activeCel(rig.store)), expected).toEqual([expected]);
      expect(rig.calls).toEqual([`pen.down ${expected} b0`, `pen.up ${expected}`]);
    }
  });

  it('zoom 12, pan (10,-6)에서도 화소 중심 클릭이 그 화소 하나만 칠한다(origin (218,102))', () => {
    // originX = floor((800-384)/2)+10 = 218, originY = floor((600-384)/2)-6 = 102
    // 중심 클라이언트 x = 10 + (218 + 12x + 6)/2, y = 20 + (102 + 12y + 6)/2
    const cases: [{ x: number; y: number }, string][] = [
      [{ x: 122, y: 74 }, '0,0'],
      [{ x: 308, y: 260 }, '31,31'],
      [{ x: 212, y: 116 }, '15,7'],
    ];
    for (const [c, expected] of cases) {
      const rig = makeRig();
      rig.dispatch({ type: 'view.set', patch: { zoom: 12, panX: 10, panY: -6 } });
      click(rig, c.x, c.y);
      expect(opaquePoints(activeCel(rig.store)), expected).toEqual([expected]);
    }
  });

  it('(브라우저) 화소 경계에서 0.5 css px 안쪽을 클릭하면 커서 미리보기가 가리킨 칸과 칠해진 칸이 같다: 화소 5의 왼쪽 경계(클라이언트 x 166) 양쪽 0.5', () => {
    // 경계 x 166 = 10 + (272 + 8×5)/2. 166.5 → 장치 313 → (313-272)/8 = 5.125 → 5, 165.5 → 4.875 → 4
    const cases: [number, number][] = [
      [166.5, 5],
      [165.5, 4],
    ];
    for (const [clientX, px] of cases) {
      const rig = makeRig();
      rig.ctl.pointerMove(pointerEvent(clientX, CENTER_15_7.y, { button: -1 }));
      expect(rig.store.getState().hover).toEqual({ x: px, y: 7 });
      click(rig, clientX, CENTER_15_7.y);
      expect(opaquePoints(activeCel(rig.store))).toEqual([`${px},7`]);
      expect(rig.store.getState().hover).toEqual({ x: px, y: 7 });
    }
  });

  it('문서 밖을 가리키면 범위 밖 좌표를 자르지 않고 그대로 도구와 hover에 넘긴다', () => {
    const rig = makeRig();
    // 화소 (-1, 0) 중심 = (144, 108)
    rig.ctl.pointerMove(pointerEvent(144, 108, { button: -1 }));
    expect(rig.store.getState().hover).toEqual({ x: -1, y: 0 });
    click(rig, 144, 108);
    expect(rig.calls).toEqual(['pen.down -1,0 b0', 'pen.up -1,0']);
    expect(opaquePoints(activeCel(rig.store))).toEqual([]);
  });
});

describe('획 입력', () => {
  // 6×4 문서, zoom 8: origin = (floor((800-48)/2), floor((600-32)/2)) = (376, 284)
  // 화소 중심 클라이언트 = (10 + (376 + 8x + 4)/2, 20 + (284 + 8y + 4)/2) = (200 + 4x, 164 + 4y)
  const c = (x: number, y: number) => ({ x: 200 + 4 * x, y: 164 + 4 * y });

  it('누름~끌기~뗌이 실행 취소 한 단계이고, 실행 취소 뒤 셀이 획 전 사본과 같다', () => {
    const rig = makeRig(6, 4);
    const before = Array.from(activeCel(rig.store).data);
    const depth0 = rig.store.history.undoDepth();
    rig.ctl.pointerDown(pointerEvent(c(0, 0).x, c(0, 0).y));
    const path: [number, number][] = [
      [1, 0],
      [2, 1],
      [3, 1],
      [4, 2],
    ];
    for (const [x, y] of path) rig.ctl.pointerMove(pointerEvent(c(x, y).x, c(x, y).y, { button: -1 }));
    rig.ctl.pointerUp(pointerEvent(c(5, 3).x, c(5, 3).y));
    expect(toRows(activeCel(rig.store))).toEqual([
      'KK....', //
      '..KK..',
      '....K.',
      '.....K',
    ]);
    expect(rig.store.history.undoDepth()).toBe(depth0 + 1);
    rig.dispatch({ type: 'edit.undo' });
    expect(Array.from(activeCel(rig.store).data)).toEqual(before);
  });

  it('누르는 동안 같은 화소 안에서 움직이면 hover.set과 tool.move를 다시 부르지 않는다', () => {
    const rig = makeRig(6, 4);
    rig.ctl.pointerMove(pointerEvent(200, 164, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(201, 165, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(201.9, 165.9, { button: -1 }));
    expect(countType(rig.actions, 'hover.set')).toBe(1);
    rig.ctl.pointerDown(pointerEvent(200, 164));
    rig.ctl.pointerMove(pointerEvent(200.5, 164.5, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(201.5, 165, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(204, 164, { button: -1 }));
    rig.ctl.pointerUp(pointerEvent(204, 164));
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.move 1,0', 'pen.up 1,0']);
    expect(countType(rig.actions, 'hover.set')).toBe(2);
  });

  it('(브라우저) 캔버스에서 오른쪽 클릭하면 브라우저 메뉴가 뜨지 않고 보조 색으로 칠해진다: contextmenu는 preventDefault, 버튼 2는 보조 색(#f8f8f8)', () => {
    const rig = makeRig(6, 4);
    const menu = { defaultPrevented: false, preventDefault(): void { this.defaultPrevented = true; } };
    rig.ctl.contextMenu(menu);
    expect(menu.defaultPrevented).toBe(true);
    click(rig, c(2, 1).x, c(2, 1).y, { button: 2 });
    expect(rig.calls).toEqual(['pen.down 2,1 b2', 'pen.up 2,1']);
    expect(toRows(activeCel(rig.store))).toEqual([
      '......', //
      '..W...',
      '......',
      '......',
    ]);
  });

  it('뒤로·앞으로 같은 다른 버튼(3, 4)은 도구에 넘기지 않는다', () => {
    const rig = makeRig(6, 4);
    click(rig, c(1, 1).x, c(1, 1).y, { button: 3 });
    click(rig, c(1, 1).x, c(1, 1).y, { button: 4 });
    expect(rig.calls).toEqual([]);
    expect(rig.captured.size).toBe(0);
  });

  it('두 번째 포인터(멀티 터치)는 첫 포인터를 뗄 때까지 무시한다', () => {
    const rig = makeRig(6, 4);
    rig.ctl.pointerDown(pointerEvent(c(0, 0).x, c(0, 0).y, { id: 1 }));
    rig.ctl.pointerDown(pointerEvent(c(5, 3).x, c(5, 3).y, { id: 2 }));
    rig.ctl.pointerMove(pointerEvent(c(5, 2).x, c(5, 2).y, { id: 2, button: -1 }));
    rig.ctl.pointerUp(pointerEvent(c(5, 2).x, c(5, 2).y, { id: 2 }));
    rig.ctl.pointerUp(pointerEvent(c(0, 0).x, c(0, 0).y, { id: 1 }));
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.up 0,0']);
  });

  it('누르면 포인터를 캡처하고 떼면 해제하며, 누르는 동안 isBusy가 true라 단축키(E)가 무시된다', () => {
    const rig = makeRig(6, 4);
    rig.ctl.pointerDown(pointerEvent(c(0, 0).x, c(0, 0).y, { id: 7 }));
    expect(rig.captured.has(7)).toBe(true);
    expect(rig.ctl.isBusy()).toBe(true);
    rig.keydown(keyEvent('KeyE'));
    expect(rig.store.getState().tool).toBe('pen');
    rig.ctl.pointerUp(pointerEvent(c(0, 0).x, c(0, 0).y, { id: 7 }));
    expect(rig.captured.has(7)).toBe(false);
    expect(rig.ctl.isBusy()).toBe(false);
    rig.keydown(keyEvent('KeyE'));
    expect(rig.store.getState().tool).toBe('eraser');
  });
});

describe('Alt 스포이트', () => {
  it('(브라우저) 펜 도구에서 Alt를 누른 채 클릭하면 화소가 바뀌지 않고 primary가 그 화소 색이 된다', () => {
    const rig = makeRig();
    // 준비: (15,7)에 빨강을 칠해 둔다(히스토리 트랜잭션으로)
    const tx = rig.store.history.beginTransaction('준비');
    const s0 = rig.store.getState();
    setPixel(tx.cel(s0.activeLayerId, s0.doc.frames[0]?.id ?? ''), 15, 7, RED);
    tx.commit();
    const before = Array.from(activeCel(rig.store).data);

    click(rig, CENTER_15_7.x, CENTER_15_7.y, { alt: true });
    const s = rig.store.getState();
    expect(rig.calls).toEqual(['eyedropper.down 15,7 b0 alt', 'eyedropper.up 15,7']);
    expect(Array.from(activeCel(rig.store).data)).toEqual(before);
    expect(s.primary).toEqual(RED);
    expect(s.tool).toBe('pen');
  });

  it('Alt+Shift로 누르면 조합 쪽이 우선이라 펜이 그대로 처리한다', () => {
    const rig = makeRig();
    click(rig, CENTER_15_7.x, CENTER_15_7.y, { alt: true, shift: true });
    expect(rig.calls).toEqual(['pen.down 15,7 b0 alt shift', 'pen.up 15,7']);
    expect(opaquePoints(activeCel(rig.store))).toEqual(['15,7']);
  });

  it('누르는 순간 정한 도구로 뗄 때까지 처리한다(누르는 도중 Alt를 떼도 스포이트가 끝을 받는다)', () => {
    const rig = makeRig();
    rig.ctl.pointerDown(pointerEvent(CENTER_0_0.x, CENTER_0_0.y, { alt: true }));
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x + 4, CENTER_0_0.y, { button: -1 }));
    rig.ctl.pointerUp(pointerEvent(CENTER_0_0.x + 4, CENTER_0_0.y));
    expect(rig.calls).toEqual(['eyedropper.down 0,0 b0 alt', 'eyedropper.move 1,0', 'eyedropper.up 1,0']);
  });

  it('Alt만 누른 채 캔버스 위를 움직이면 커서가 스포이트 커서가 되고, Alt를 떼고 움직이면 도구 커서로 돌아온다', () => {
    const rig = makeRig();
    expect(rig.cursor()).toBe('cursor-pen');
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x, CENTER_0_0.y, { button: -1, alt: true }));
    expect(rig.cursor()).toBe('cursor-eyedropper');
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x, CENTER_0_0.y, { button: -1 }));
    expect(rig.cursor()).toBe('cursor-pen');
  });
});

describe('획 취소', () => {
  it('(브라우저) 끌기 도중 Esc를 누르면 셀 해시가 획 전과 같고 undoDepth가 그대로이며 선택 영역은 해제되지 않는다', () => {
    const rig = makeRig();
    rig.dispatch({ type: 'selection.set', rect: { x: 0, y: 0, w: 4, h: 4 } });
    const before = Array.from(activeCel(rig.store).data);
    const depth = rig.store.history.undoDepth();

    rig.ctl.pointerDown(pointerEvent(CENTER_0_0.x, CENTER_0_0.y));
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x + 4, CENTER_0_0.y, { button: -1 }));
    expect(opaquePoints(activeCel(rig.store))).toEqual(['0,0', '1,0']);

    // 같은 Esc 이벤트가 캔버스 입력(window 캡처 단계) → 단축키 처리기(버블 단계) 순서로 간다
    const esc = keyEvent('Escape', { key: 'Escape' });
    rig.ctl.keyDown(esc);
    rig.keydown(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(Array.from(activeCel(rig.store).data)).toEqual(before);
    expect(rig.store.history.undoDepth()).toBe(depth);
    expect(rig.store.getState().selection).toEqual({ x: 0, y: 0, w: 4, h: 4 });

    // 취소 뒤 계속 끌거나 떼도 도구에 넘기지 않는다
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x + 8, CENTER_0_0.y, { button: -1 }));
    rig.ctl.pointerUp(pointerEvent(CENTER_0_0.x + 8, CENTER_0_0.y));
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.move 1,0', 'pen.cancel']);
    expect(Array.from(activeCel(rig.store).data)).toEqual(before);
    expect(rig.captured.size).toBe(0);
  });

  it('누르지 않을 때의 Esc는 캔버스 입력이 막지 않아 단축키 표대로 선택 영역을 해제한다', () => {
    const rig = makeRig();
    rig.dispatch({ type: 'selection.set', rect: { x: 0, y: 0, w: 4, h: 4 } });
    const esc = keyEvent('Escape');
    rig.ctl.keyDown(esc);
    expect(esc.defaultPrevented).toBe(false);
    rig.keydown(esc);
    expect(rig.store.getState().selection).toBeNull();
  });

  it('pointercancel·lostpointercapture·창 blur는 누르던 획을 취소해 셀을 획 전으로 돌린다', () => {
    const hows: ('pointercancel' | 'blur')[] = ['pointercancel', 'blur'];
    for (const how of hows) {
      const rig = makeRig();
      const before = Array.from(activeCel(rig.store).data);
      rig.ctl.pointerDown(pointerEvent(CENTER_15_7.x, CENTER_15_7.y, { id: 3 }));
      expect(opaquePoints(activeCel(rig.store))).toEqual(['15,7']);
      if (how === 'pointercancel') rig.ctl.pointerCancel(3);
      else rig.ctl.blur();
      expect(rig.calls, how).toEqual(['pen.down 15,7 b0', 'pen.cancel']);
      expect(Array.from(activeCel(rig.store).data), how).toEqual(before);
      expect(rig.store.history.undoDepth(), how).toBe(0);
      expect(rig.ctl.isBusy(), how).toBe(false);
    }
  });

  it('다른 포인터의 cancel이나 뗀 뒤의 lostpointercapture는 아무것도 취소하지 않는다', () => {
    const rig = makeRig();
    rig.ctl.pointerDown(pointerEvent(CENTER_15_7.x, CENTER_15_7.y, { id: 3 }));
    rig.ctl.pointerCancel(9);
    rig.ctl.pointerUp(pointerEvent(CENTER_15_7.x, CENTER_15_7.y, { id: 3 }));
    rig.ctl.pointerCancel(3); // 캡처 해제로 뒤늦게 온 lostpointercapture
    expect(rig.calls).toEqual(['pen.down 15,7 b0', 'pen.up 15,7']);
    expect(rig.store.history.undoDepth()).toBe(1);
  });

  it('destroy는 누르던 획을 취소하고 저장소 구독을 끊는다', () => {
    const rig = makeRig();
    rig.ctl.pointerDown(pointerEvent(CENTER_0_0.x, CENTER_0_0.y));
    rig.ctl.destroy();
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.cancel']);
    const cursor = rig.cursor();
    rig.dispatch({ type: 'tool.select', tool: 'fill' });
    expect(rig.cursor()).toBe(cursor);
  });
});

describe('화면 이동과 휠 줌', () => {
  it('(브라우저) Space를 누른 채 끌면 view.panX·panY만 바뀌고 셀 해시는 그대로다. 휠을 돌려도 zoom은 ZOOM_LEVELS 값이다 — 앞 문장(Space 끌기): 비율 2에서 (+10, -5) css 끌기는 pan (+20, -10)', () => {
    const rig = makeRig();
    const before = Array.from(activeCel(rig.store).data);
    const space = keyEvent('Space', { key: ' ' });
    rig.ctl.keyDown(space);
    expect(space.defaultPrevented).toBe(true);
    expect(rig.cursor()).toBe('grab');

    const down = pointerEvent(100, 100);
    rig.ctl.pointerDown(down);
    expect(down.defaultPrevented).toBe(true);
    expect(rig.cursor()).toBe('grabbing');
    expect(rig.ctl.isBusy()).toBe(true);
    rig.ctl.pointerMove(pointerEvent(110, 95, { button: -1 }));
    expect(rig.store.getState().view).toEqual({ zoom: 8, panX: 20, panY: -10, showGrid: true });
    // 이동량은 시작점 기준이라 0.5 css px씩 움직여도 반올림 오차가 쌓이지 않는다(1.5 css → 3 장치)
    rig.ctl.pointerMove(pointerEvent(110.5, 95, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(111, 95, { button: -1 }));
    rig.ctl.pointerMove(pointerEvent(111.5, 95, { button: -1 }));
    expect(rig.store.getState().view).toEqual({ zoom: 8, panX: 23, panY: -10, showGrid: true });
    rig.ctl.pointerUp(pointerEvent(111.5, 95));
    expect(rig.ctl.isBusy()).toBe(false);
    expect(rig.cursor()).toBe('grab');
    rig.ctl.keyUp(keyEvent('Space'));
    expect(rig.cursor()).toBe('cursor-pen');

    expect(rig.calls).toEqual([]);
    expect(Array.from(activeCel(rig.store).data)).toEqual(before);
    expect(rig.store.history.undoDepth()).toBe(0);
    const viewSets = rig.actions.filter((a) => a.type === 'view.set');
    expect(viewSets.length).toBeGreaterThan(0);
    for (const a of viewSets) {
      if (a.type === 'view.set') expect(Object.keys(a.patch).sort()).not.toContain('zoom');
    }
  });

  it('CSS 대 장치 비율이 1.5여도 끌기 이동량을 시작점 기준으로 바꿔 반올림 오차가 쌓이지 않는다: 1 css씩 4번 → pan 6', () => {
    const rig = makeRig(32, 32, { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 600, deviceHeight: 450 });
    rig.ctl.keyDown(keyEvent('Space'));
    rig.ctl.pointerDown(pointerEvent(100, 100));
    const pans: number[] = [];
    for (const x of [101, 102, 103, 104]) {
      rig.ctl.pointerMove(pointerEvent(x, 100, { button: -1 }));
      pans.push(rig.store.getState().view.panX);
    }
    // 1.5, 3, 4.5, 6을 반올림: 2, 3, 5(4.5 → 5), 6. 한 번씩 반올림해 더하면 2, 4, 6, 8로 어긋난다
    expect(pans).toEqual([2, 3, 5, 6]);
    rig.ctl.pointerUp(pointerEvent(104, 100));
    expect(rig.store.getState().view.panY).toBe(0);
  });

  it('가운데 버튼으로 끌어도 화면만 이동한다', () => {
    const rig = makeRig();
    rig.ctl.pointerDown(pointerEvent(50, 50, { button: 1 }));
    rig.ctl.pointerMove(pointerEvent(40, 70, { button: -1 }));
    rig.ctl.pointerUp(pointerEvent(40, 70, { button: 1 }));
    expect(rig.store.getState().view).toEqual({ zoom: 8, panX: -20, panY: 40, showGrid: true });
    expect(rig.calls).toEqual([]);
  });

  it('텍스트 입력칸에서 누른 Space는 가로채지 않는다(기본 동작 유지, 화면 이동 준비 안 함)', () => {
    const rig = makeRig();
    const space = keyEvent('Space', { key: ' ', target: TEXT_INPUT });
    rig.ctl.keyDown(space);
    expect(space.defaultPrevented).toBe(false);
    expect(rig.cursor()).toBe('cursor-pen');
    click(rig, CENTER_0_0.x, CENTER_0_0.y);
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.up 0,0']);
  });

  it('창 blur는 Space 누름 상태를 푼다(keyup을 놓쳐도 계속 화면 이동 모드에 머물지 않는다)', () => {
    const rig = makeRig();
    rig.ctl.keyDown(keyEvent('Space'));
    rig.ctl.blur();
    expect(rig.cursor()).toBe('cursor-pen');
    click(rig, CENTER_0_0.x, CENTER_0_0.y);
    expect(rig.calls).toEqual(['pen.down 0,0 b0', 'pen.up 0,0']);
  });

  it('(브라우저) Space를 누른 채 끌면 view.panX·panY만 바뀌고 셀 해시는 그대로다. 휠을 돌려도 zoom은 ZOOM_LEVELS 값이다 — 뒤 문장(휠): 확대 끝(64)과 축소 끝(1)에서 멈추고 매 이벤트 preventDefault한다', () => {
    const rig = makeRig();
    const zooms: number[] = [];
    let t = 0;
    for (let i = 0; i < 8; i++) {
      const e = wheelEvent(-100, CENTER_15_7.x, CENTER_15_7.y, (t += 40));
      rig.ctl.wheel(e);
      expect(e.defaultPrevented).toBe(true);
      zooms.push(rig.store.getState().view.zoom);
    }
    expect(zooms).toEqual([12, 16, 24, 32, 48, 64, 64, 64]);
    for (let i = 0; i < 14; i++) {
      rig.ctl.wheel(wheelEvent(100, CENTER_15_7.x, CENTER_15_7.y, (t += 40)));
      zooms.push(rig.store.getState().view.zoom);
    }
    expect(zooms.slice(8)).toEqual([48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1, 1, 1, 1]);
    for (const z of zooms) expect(ZOOM_LEVELS).toContain(z);
    for (const a of rig.actions) {
      if (a.type === 'view.set') {
        for (const v of [a.patch.zoom, a.patch.panX, a.patch.panY]) if (v !== undefined) expect(Number.isInteger(v)).toBe(true);
      }
    }
  });

  it('휠 확대는 포인터 아래 화소를 유지한다: (15,7) 중심에서 8→12로 확대해도 같은 위치가 (15,7)을 가리킨다', () => {
    const rig = makeRig();
    rig.ctl.pointerMove(pointerEvent(CENTER_15_7.x, CENTER_15_7.y, { button: -1 }));
    expect(rig.store.getState().hover).toEqual({ x: 15, y: 7 });
    rig.ctl.wheel(wheelEvent(-100, CENTER_15_7.x, CENTER_15_7.y, 0));
    expect(rig.store.getState().view.zoom).toBe(12);
    click(rig, CENTER_15_7.x, CENTER_15_7.y);
    expect(opaquePoints(activeCel(rig.store))).toEqual(['15,7']);
  });

  it('키보드 줌처럼 보기가 바뀌면 포인터가 그대로여도 hover를 새 보기 기준으로 다시 계산한다', async () => {
    const rig = makeRig();
    rig.ctl.pointerMove(pointerEvent(CENTER_15_7.x, CENTER_15_7.y, { button: -1 }));
    expect(rig.store.getState().hover).toEqual({ x: 15, y: 7 });
    rig.keydown(keyEvent('Equal'));
    expect(rig.store.getState().view.zoom).toBe(12);
    await Promise.resolve();
    // zoom 12, pan 0: origin (208, 108). 클라이언트 (208,136) → 장치 (396, 232) → ((396-208)/12, (232-108)/12) = (15.6, 10.3)
    expect(rig.store.getState().hover).toEqual({ x: 15, y: 10 });
  });
});

describe('hover와 커서', () => {
  it('누르지 않을 때 포인터가 캔버스를 벗어나면 hover가 null이 되고, 누르는 동안에는 그대로다', () => {
    const rig = makeRig();
    rig.ctl.pointerMove(pointerEvent(CENTER_0_0.x, CENTER_0_0.y, { button: -1 }));
    rig.ctl.pointerDown(pointerEvent(CENTER_0_0.x, CENTER_0_0.y));
    rig.ctl.pointerLeave();
    expect(rig.store.getState().hover).toEqual({ x: 0, y: 0 });
    rig.ctl.pointerUp(pointerEvent(CENTER_0_0.x, CENTER_0_0.y));
    rig.ctl.pointerLeave();
    expect(rig.store.getState().hover).toBeNull();
  });

  it('캔버스 커서는 현재 도구의 cursor이고, 도구가 바뀌면 따라 바뀐다', () => {
    const rig = makeRig();
    expect(rig.cursor()).toBe('cursor-pen');
    rig.dispatch({ type: 'tool.select', tool: 'fill' });
    expect(rig.cursor()).toBe('cursor-fill');
    rig.keydown(keyEvent('KeyM'));
    expect(rig.cursor()).toBe('cursor-select');
  });
});
