import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { commandsApi } from '../core/commands';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import type { Action, DocChange, EditorState, EditorStore, EffectSettings, PixelDocument, RGBA, StoreChange } from '../core/types';
import { CANVAS_COLORS } from '../render/types';
import {
  EFFECT_SCOPE_LABELS,
  colorReplaceAction,
  createEffectsPanel,
  effectsColorPatch,
  outlineApplyAction,
  parseEffectScope,
  parseNeighborhood,
  parseOutlinePlacement,
} from './effects-panel';
import {
  checkerCellsB,
  createPreviewPanel,
  createPreviewPanelWith,
  frameAt,
  needsPreviewRedraw,
  previewBackgroundFromHex,
  previewCanvasSize,
  previewCssSize,
} from './preview-panel';
import type { PreviewTimer } from './preview-panel';
import { UI_CLASSES, UI_ELEMENT_IDS, UI_THEME_VARS } from './types';
import type { Dispatch, Panel, PanelContext } from './types';

// ─────────────────────────────────────────────────────────────
// 가짜 DOM: 패널이 쓰는 DOM API만 흉내 낸다(Vitest 환경이 node라 DOM이 없다).
// 캔버스는 화소 배열을 가진 작은 소프트웨어 캔버스로, 크기를 바꾸면 브라우저처럼 화소를 지우고
// imageSmoothingEnabled를 기본값(true)으로 되돌린다. drawImage는 최근접 확대로 칠하고 호출 시점의
// imageSmoothingEnabled 값을 기록한다.
// ─────────────────────────────────────────────────────────────

interface FakeEvent {
  readonly type: string;
  readonly target: FakeElement;
  preventDefault(): void;
}
type FakeListener = (ev: FakeEvent) => void;

class FakeClassList {
  constructor(private readonly classes: Set<string>) {}
  add(...names: string[]): void {
    for (const n of names) this.classes.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.classes.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.classes.has(name);
    if (on) this.classes.add(name);
    else this.classes.delete(name);
    return on;
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;
  readonly classes = new Set<string>();
  readonly classList = new FakeClassList(this.classes);
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, FakeListener[]>();
  id = '';
  title = '';
  type = '';
  name = '';
  placeholder = '';
  hidden = false;
  private ownText = '';
  private plainValue = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get value(): string {
    return this.plainValue;
  }
  set value(v: string) {
    this.plainValue = String(v);
  }
  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(v: string) {
    this.classes.clear();
    for (const n of v.split(/\s+/)) if (n !== '') this.classes.add(n);
  }
  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.ownText = v;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  appendChild(child: FakeElement): FakeElement {
    child.remove();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parent === null) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: FakeListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: FakeListener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((f) => f !== fn),
    );
  }
  fire(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, target: this, preventDefault() {} });
  }
  click(): void {
    this.fire('click');
  }
  /** 사용자가 입력칸에 글자를 넣고 Enter를 누른 것과 같은 순서(input → change) */
  typeAndCommit(text: string): void {
    this.value = text;
    this.fire('input');
    this.fire('change');
  }
}

/** 브라우저 select처럼 option에 없는 값을 대입하면 ''가 된다 */
class FakeSelect extends FakeElement {
  private chosen: string | null = null;
  override get value(): string {
    if (this.chosen !== null) return this.chosen;
    const first = this.children.find((c) => c.tagName === 'OPTION');
    return first === undefined ? '' : first.value;
  }
  override set value(v: string) {
    const s = String(v);
    this.chosen = this.children.some((c) => c.tagName === 'OPTION' && c.value === s) ? s : '';
  }
  optionTexts(): string[] {
    return this.children.filter((c) => c.tagName === 'OPTION').map((c) => c.textContent);
  }
}

interface FakeImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

class FakeContext2D {
  imageSmoothingEnabled = true;
  fillStyle = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  readonly drawLog: { readonly smoothing: boolean; readonly dw: number; readonly dh: number }[] = [];

  constructor(private readonly canvas: FakeCanvas) {}

  resetState(): void {
    this.imageSmoothingEnabled = true;
    this.fillStyle = '#000000';
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
  }
  private forRect(x: number, y: number, w: number, h: number, fn: (i: number, px: number, py: number) => void): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.floor(x + w));
    const y1 = Math.min(this.canvas.height, Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) fn((py * this.canvas.width + px) * 4, px, py);
    }
  }
  /** 비프리멀티플라이 source-over. 테스트는 불투명·투명 화소만 정확히 비교한다 */
  private blend(i: number, c: RGBA): void {
    const d = this.canvas.pixels;
    const sa = (c.a / 255) * this.globalAlpha;
    if (sa <= 0) return;
    const da = d[i + 3] / 255;
    const outA = sa + da * (1 - sa);
    d[i] = Math.round((c.r * sa + d[i] * da * (1 - sa)) / outA);
    d[i + 1] = Math.round((c.g * sa + d[i + 1] * da * (1 - sa)) / outA);
    d[i + 2] = Math.round((c.b * sa + d[i + 2] * da * (1 - sa)) / outA);
    d[i + 3] = Math.round(outA * 255);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.forRect(x, y, w, h, (i) => this.canvas.pixels.fill(0, i, i + 4));
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const c = colorApi.parseHex(this.fillStyle);
    if (c === null) throw new Error(`가짜 캔버스가 해석하지 못하는 fillStyle: ${this.fillStyle}`);
    this.forRect(x, y, w, h, (i) => this.blend(i, c));
  }
  createImageData(w: number, h: number): FakeImageData {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  putImageData(img: FakeImageData, dx: number, dy: number): void {
    this.forRect(dx, dy, img.width, img.height, (i, px, py) => {
      const s = ((py - dy) * img.width + (px - dx)) * 4;
      this.canvas.pixels.set(img.data.subarray(s, s + 4), i);
    });
  }
  drawImage(src: FakeCanvas, dx: number, dy: number, dw: number, dh: number): void {
    if (!(src instanceof FakeCanvas)) throw new Error('가짜 캔버스는 캔버스 원본만 그린다');
    this.drawLog.push({ smoothing: this.imageSmoothingEnabled, dw, dh });
    this.forRect(dx, dy, dw, dh, (i, px, py) => {
      const sx = Math.floor(((px - dx) * src.width) / dw);
      const sy = Math.floor(((py - dy) * src.height) / dh);
      const s = (sy * src.width + sx) * 4;
      const p = src.pixels;
      this.blend(i, { r: p[s], g: p[s + 1], b: p[s + 2], a: p[s + 3] });
    });
  }
}

class FakeCanvas extends FakeElement {
  private w = 300;
  private h = 150;
  pixels = new Uint8ClampedArray(300 * 150 * 4);
  readonly ctx = new FakeContext2D(this);
  get width(): number {
    return this.w;
  }
  set width(v: number) {
    this.w = v;
    this.resetCanvas();
  }
  get height(): number {
    return this.h;
  }
  set height(v: number) {
    this.h = v;
    this.resetCanvas();
  }
  private resetCanvas(): void {
    this.pixels = new Uint8ClampedArray(this.w * this.h * 4);
    this.ctx.resetState();
  }
  getContext(kind: string): FakeContext2D | null {
    return kind === '2d' ? this.ctx : null;
  }
  pixel(x: number, y: number): RGBA {
    const i = (y * this.w + x) * 4;
    const p = this.pixels;
    return { r: p[i], g: p[i + 1], b: p[i + 2], a: p[i + 3] };
  }
}

class FakeDocument {
  readonly body = new FakeElement('body');
  readonly created: FakeElement[] = [];
  createElement(tag: string): FakeElement {
    const t = tag.toLowerCase();
    const el = t === 'canvas' ? new FakeCanvas(t) : t === 'select' ? new FakeSelect(t) : new FakeElement(t);
    this.created.push(el);
    return el;
  }
  getElementById(id: string): FakeElement | null {
    return descendants(this.body).find((e) => e.id === id) ?? null;
  }
}

function descendants(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [root];
  for (const c of root.children) out.push(...descendants(c));
  return out;
}

let fakeDoc = new FakeDocument();

beforeEach(() => {
  fakeDoc = new FakeDocument();
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
  // 미리보기 CSS 크기 테스트가 붙인 가짜 창 값(Node의 globalThis에는 원래 없다)
  Reflect.deleteProperty(globalThis, 'devicePixelRatio');
  Reflect.deleteProperty(globalThis, 'addEventListener');
  Reflect.deleteProperty(globalThis, 'removeEventListener');
});

/** 브라우저의 window.devicePixelRatio 대신 globalThis에 값을 둔다 */
function setDpr(value: number): void {
  Object.defineProperty(globalThis, 'devicePixelRatio', { value, configurable: true, writable: true });
}

/** 가짜 창 이벤트. globalThis에 addEventListener·removeEventListener를 붙이고 등록된 리스너를 부른다 */
class FakeWindowEvents {
  private readonly listeners = new Map<string, unknown[]>();

  constructor() {
    const add = (type: string, fn: unknown): void => {
      const list = this.listeners.get(type) ?? [];
      if (!list.includes(fn)) list.push(fn);
      this.listeners.set(type, list);
    };
    const remove = (type: string, fn: unknown): void => {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((f) => f !== fn),
      );
    };
    Object.defineProperty(globalThis, 'addEventListener', { value: add, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'removeEventListener', { value: remove, configurable: true, writable: true });
  }

  count(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }

  fire(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      if (typeof fn === 'function') fn({ type });
    }
  }
}

/** 패널이 돌려준 el(타입은 HTMLElement)에 해당하는 가짜 요소 */
function fakeOf(el: unknown): FakeElement {
  const f = fakeDoc.created.find((e) => Object.is(e, el));
  if (f === undefined) throw new Error('가짜 문서가 만든 요소가 아니다');
  return f;
}

function find(root: FakeElement, pred: (e: FakeElement) => boolean, what: string): FakeElement {
  const found = descendants(root).filter(pred);
  if (found.length !== 1) throw new Error(`${what} 요소가 ${found.length}개다`);
  return found[0];
}

const byAttr = (root: FakeElement, name: string, value: string): FakeElement =>
  find(root, (e) => e.getAttribute(name) === value, `[${name}="${value}"]`);
const byText = (root: FakeElement, tag: string, text: string): FakeElement =>
  find(root, (e) => e.tagName === tag.toUpperCase() && e.textContent === text, `${tag} '${text}'`);
const byName = (root: FakeElement, name: string): FakeElement => find(root, (e) => e.name === name, `name=${name}`);

function selectByName(root: FakeElement, name: string): FakeSelect {
  const el = byName(root, name);
  if (!(el instanceof FakeSelect)) throw new Error(`${name}은 select가 아니다`);
  return el;
}

function previewCanvas(): FakeCanvas {
  const el = fakeDoc.getElementById(UI_ELEMENT_IDS.previewCanvas);
  if (!(el instanceof FakeCanvas)) throw new Error('미리보기 캔버스를 찾지 못했다');
  return el;
}

// ─────────────────────────────────────────────────────────────
// 저장소·디스패치 문맥. actionsApi는 같은 웨이브(core-actions)라 쓰지 않고,
// 상태만 바꾸는 액션 세 가지를 계약 주석대로 저장소에 반영하는 가짜 디스패치를 쓴다. 받은 액션은 모두 기록한다.
// 실제 액션 처리처럼 값이 그대로면 저장소를 고치지 않는다(알림 없음). 저장소는 === 비교라
// 새 객체를 넣으면 같은 값이어도 알리기 때문에, 그대로 두면 "알림이 없을 때" 경우를 검사할 수 없다.
// ─────────────────────────────────────────────────────────────

/** 숫자·문자열·불리언과 그것으로 된 일반 객체의 구조 비교 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameValue(Reflect.get(a, k), Reflect.get(b, k)));
}

function applyStateAction(store: EditorStore, action: Action): void {
  const s = store.getState();
  switch (action.type) {
    case 'preview.set': {
      const preview = { ...s.preview, ...action.patch };
      if (!sameValue(preview, s.preview)) store.set({ preview });
      return;
    }
    case 'preview.togglePlay':
      store.set({ preview: { ...s.preview, playing: !s.preview.playing } });
      return;
    case 'effects.set': {
      const effects = { ...s.effects, ...action.patch };
      if (!sameValue(effects, s.effects)) store.set({ effects });
      return;
    }
    default:
      return;
  }
}

/** 저장소 알림 가운데 key가 들어 있는 알림 수를 세는 함수 */
function countChanges(store: EditorStore, key: keyof EditorState): () => number {
  let n = 0;
  store.subscribe((c) => {
    if (c.keys.has(key)) n++;
  });
  return () => n;
}

interface Harness<P extends Panel> {
  readonly store: EditorStore;
  readonly log: Action[];
  readonly panel: P;
  readonly root: FakeElement;
}

/** main.ts처럼 패널을 만들고 update(state, null) 뒤 저장소 알림마다 update를 부른다 */
function mount<P extends Panel>(doc: PixelDocument, make: (ctx: PanelContext) => P): Harness<P> {
  const store = storeApi.create(doc);
  const log: Action[] = [];
  const dispatch: Dispatch = (action) => {
    log.push(action);
    applyStateAction(store, action);
    return { ok: true };
  };
  const panel = make({ store, dispatch });
  store.subscribe((change) => panel.update(store.getState(), change));
  panel.update(store.getState(), null);
  const root = fakeOf(panel.el);
  fakeDoc.body.appendChild(root);
  return { store, log, panel, root };
}

class FakeTimer implements PreviewTimer {
  time = 1000;
  private nextId = 1;
  private readonly pending = new Map<number, () => void>();
  now(): number {
    return this.time;
  }
  request(callback: () => void): number {
    const id = this.nextId++;
    this.pending.set(id, callback);
    return id;
  }
  cancel(handle: number): void {
    this.pending.delete(handle);
  }
  get pendingCount(): number {
    return this.pending.size;
  }
  /** ms 동안 step 간격으로 시간을 보내며 그때까지 요청된 콜백을 부른다. 매 단계 뒤 onStep */
  advance(ms: number, step = 16, onStep?: () => void): void {
    const end = this.time + ms;
    while (this.time < end) {
      this.time = Math.min(end, this.time + step);
      const callbacks = [...this.pending.values()];
      this.pending.clear();
      for (const cb of callbacks) cb();
      onStep?.();
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 화소 고정 자료
// ─────────────────────────────────────────────────────────────

type Legend = Readonly<Record<string, RGBA>>;

function hexColor(hex: string): RGBA {
  const c = colorApi.parseHex(hex);
  if (c === null) throw new Error(`색 '${hex}'를 해석하지 못했다`);
  return c;
}

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const GREEN: RGBA = { r: 0, g: 255, b: 0, a: 255 };
const TEAL: RGBA = { r: 8, g: 24, b: 24, a: 255 }; // #081818
const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 255 };
const CHECKER_A = hexColor(CANVAS_COLORS.checkerA);
const CHECKER_B = hexColor(CANVAS_COLORS.checkerB);

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  R: RED,
  G: GREEN,
  T: TEAL,
  W: WHITE,
  A: CHECKER_A,
  B: CHECKER_B,
};

/** 셀에 격자를 그린다(테스트 준비 단계: 저장소를 만들기 전 문서 고정 자료) */
function paintCel(doc: PixelDocument, layerIndex: number, frameIndex: number, rows: readonly string[], legend: Legend = LEGEND): void {
  const cel = documentApi.celAt(doc, layerIndex, frameIndex);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const c = legend[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      bufferApi.set(cel, x, y, c);
    }
  });
}

/** 캔버스 화소를 범례 문자로 바꾼다. 범례에 없는 색은 '?' */
function canvasRows(canvas: FakeCanvas, legend: Legend = LEGEND): string[] {
  const entries = Object.entries(legend);
  const rows: string[] = [];
  for (let y = 0; y < canvas.height; y++) {
    let row = '';
    for (let x = 0; x < canvas.width; x++) {
      const p = canvas.pixel(x, y);
      const hit = entries.find(([, c]) => colorApi.equals(c, p));
      row += hit === undefined ? '?' : hit[0];
    }
    rows.push(row);
  }
  return rows;
}

function newDoc(width: number, height: number): PixelDocument {
  return documentApi.create({ width, height });
}

/** 프레임을 count개로 늘린 문서. 새 프레임 시간은 duration */
function docWithFrames(width: number, height: number, count: number, duration: number): PixelDocument {
  const doc = newDoc(width, height);
  doc.frames[0].duration = duration;
  while (doc.frames.length < count) commandsApi.addFrame(doc, doc.frames.length, duration).apply(doc);
  return doc;
}

function allCelHashes(doc: PixelDocument): string[] {
  const out: string[] = [];
  for (const layer of doc.layers) for (const f of doc.frames) out.push(bufferApi.hash(documentApi.getCel(doc, layer.id, f.id)));
  return out;
}

function change(keys: readonly (keyof EditorState)[], doc: DocChange | null, live = false): StoreChange {
  return { keys: new Set(keys), doc, live };
}

// ─────────────────────────────────────────────────────────────
// frameAt
// ─────────────────────────────────────────────────────────────

describe('frameAt', () => {
  it('frameAt([100,100,100], t)는 t=0→0, 99→0, 100→1, 299→2, 300→0이고 frameAt([100,50],120)은 1이다', () => {
    expect(frameAt([100, 100, 100], 0)).toBe(0);
    expect(frameAt([100, 100, 100], 99)).toBe(0);
    expect(frameAt([100, 100, 100], 100)).toBe(1);
    expect(frameAt([100, 100, 100], 299)).toBe(2);
    expect(frameAt([100, 100, 100], 300)).toBe(0);
    expect(frameAt([100, 50], 120)).toBe(1);
  });

  it('가장자리: 프레임 하나·여러 바퀴·소수 시간·프레임 없음·음수 시간', () => {
    expect(frameAt([100], 0)).toBe(0);
    expect(frameAt([100], 12345)).toBe(0);
    // 3바퀴(900ms) + 150ms
    expect(frameAt([100, 100, 100], 1050)).toBe(1);
    expect(frameAt([100, 50], 149.9)).toBe(1);
    expect(frameAt([100, 50], 150)).toBe(0);
    expect(frameAt([], 500)).toBe(0);
    // -10ms는 한 바퀴(300ms)에서 290ms 위치
    expect(frameAt([100, 100, 100], -10)).toBe(2);
    expect(frameAt([100, 100, 100], Number.NaN)).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────
// 미리보기 패널
// ─────────────────────────────────────────────────────────────

describe('미리보기 순수 함수', () => {
  it('미리보기 캔버스 크기는 문서 크기 × 배율이다(1×1 문서 포함)', () => {
    expect(previewCanvasSize(32, 32, 2)).toEqual({ width: 64, height: 64 });
    expect(previewCanvasSize(32, 40, 4)).toEqual({ width: 128, height: 160 });
    expect(previewCanvasSize(1, 1, 1)).toEqual({ width: 1, height: 1 });
  });

  it('체커보드 B칸은 왼쪽 위 칸이 A인 바둑판 무늬이고 가장자리 칸은 캔버스 안으로 잘린다', () => {
    expect(checkerCellsB(20, 12, 8)).toEqual([
      { x: 8, y: 0, w: 8, h: 8 },
      { x: 0, y: 8, w: 8, h: 4 },
      { x: 16, y: 8, w: 4, h: 4 },
    ]);
    expect(checkerCellsB(8, 8, 8)).toEqual([]);
  });

  it('hex 입력은 colorApi 규칙으로 단색 배경이 되고 잘못된 값은 null이다', () => {
    expect(previewBackgroundFromHex(' #081818 ')).toEqual({ kind: 'color', color: TEAL });
    expect(previewBackgroundFromHex('#FFF')).toEqual({ kind: 'color', color: WHITE });
    expect(previewBackgroundFromHex('081818')).toBeNull();
    expect(previewBackgroundFromHex('#12345')).toBeNull();
  });

  it('다시 그릴 알림: 화소·레이어·프레임·교체·live·미리보기 설정은 그리고 팔레트·이름·관계없는 키는 건너뛴다', () => {
    expect(needsPreviewRedraw(null, false)).toBe(true);
    expect(needsPreviewRedraw(change(['doc'], { kinds: ['pixels'] }, true), false)).toBe(true);
    expect(needsPreviewRedraw(change(['doc', 'revision', 'dirty'], { kinds: ['layers'] }), false)).toBe(true);
    expect(needsPreviewRedraw(change(['doc', 'revision', 'dirty'], { kinds: ['frames'] }), true)).toBe(true);
    expect(needsPreviewRedraw(change(['doc', 'revision', 'dirty'], { kinds: ['replace'] }), false)).toBe(true);
    expect(needsPreviewRedraw(change(['preview'], null), true)).toBe(true);
    expect(needsPreviewRedraw(change(['doc', 'revision', 'dirty'], { kinds: ['palette'] }), false)).toBe(false);
    expect(needsPreviewRedraw(change(['doc', 'revision', 'dirty'], { kinds: ['meta'] }), false)).toBe(false);
    expect(needsPreviewRedraw(change(['hover'], null), false)).toBe(false);
    expect(needsPreviewRedraw(change(['effects', 'primary'], null), false)).toBe(false);
    // 멈춘 상태에서는 activeFrame을 보여 주므로 그리고, 재생 중에는 재생 위치를 보여 주므로 건너뛴다
    expect(needsPreviewRedraw(change(['activeFrame'], null), false)).toBe(true);
    expect(needsPreviewRedraw(change(['activeFrame'], null), true)).toBe(false);
  });
});

describe('미리보기 패널', () => {
  it("(브라우저) 32×32 문서에서 배율 2면 미리보기 캔버스(document.getElementById('pxe-preview-canvas'))가 64×64이고 image-rendering이 pixelated, imageSmoothingEnabled가 false다", () => {
    const h = mount(newDoc(32, 32), createPreviewPanel);
    expect(h.store.getState().preview.scale).toBe(2);
    const canvas = previewCanvas();
    expect(canvas.id).toBe('pxe-preview-canvas');
    expect([canvas.width, canvas.height]).toEqual([64, 64]);
    expect(canvas.style.imageRendering).toBe('pixelated');
    expect(canvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(canvas.ctx.drawLog).toEqual([{ smoothing: false, dw: 64, dh: 64 }]);

    // 배율을 바꾸면 캔버스 크기가 바뀌어 설정이 초기화되지만, 그릴 때 다시 false로 지정한다
    byText(h.root, 'button', '4x').click();
    expect(h.log).toEqual([{ type: 'preview.set', patch: { scale: 4 } }]);
    expect([canvas.width, canvas.height]).toEqual([128, 128]);
    expect(canvas.ctx.imageSmoothingEnabled).toBe(false);
    byText(h.root, 'button', '1x').click();
    expect([canvas.width, canvas.height]).toEqual([32, 32]);
    expect(canvas.ctx.drawLog.map((d) => d.smoothing)).toEqual([false, false, false]);
    expect(canvas.ctx.drawLog.map((d) => d.dw)).toEqual([64, 128, 32]);
  });

  it('배율 버튼은 현재 배율만 켜진 상태(is-active, aria-pressed)로 보인다', () => {
    const h = mount(newDoc(8, 8), createPreviewPanel);
    const pressed = (): string[] =>
      ['1x', '2x', '4x'].filter((t) => {
        const b = byText(h.root, 'button', t);
        return b.classList.contains(UI_CLASSES.active) && b.getAttribute('aria-pressed') === 'true';
      });
    expect(pressed()).toEqual(['2x']);
    byText(h.root, 'button', '4x').click();
    expect(pressed()).toEqual(['4x']);
  });

  it('(브라우저) 배경을 #081818로 바꾸면 투명 화소 위치의 미리보기 캔버스 화소가 (8,24,24)다', () => {
    const doc = newDoc(3, 2);
    paintCel(doc, 0, 0, ['R..', '.RG']);
    const h = mount(doc, createPreviewPanel);
    const canvas = previewCanvas();

    byAttr(h.root, 'data-background', '#081818').click();
    expect(h.log).toEqual([{ type: 'preview.set', patch: { background: { kind: 'color', color: TEAL } } }]);
    expect(canvas.pixel(2, 0)).toEqual({ r: 8, g: 24, b: 24, a: 255 });
    expect(canvasRows(canvas)).toEqual([
      'RRTTTT',
      'RRTTTT',
      'TTRRGG',
      'TTRRGG',
    ]);

    // hex 입력칸으로 흰색을 지정해도 같은 경로로 배경이 바뀐다
    byName(h.root, 'preview-background').typeAndCommit('#FFFFFF');
    expect(h.log[1]).toEqual({ type: 'preview.set', patch: { background: { kind: 'color', color: WHITE } } });
    expect(canvasRows(canvas)).toEqual([
      'RRWWWW',
      'RRWWWW',
      'WWRRGG',
      'WWRRGG',
    ]);
    expect(byName(h.root, 'preview-background').value).toBe('#ffffff');
  });

  it('체커보드 배경은 계약 CANVAS_COLORS 두 색의 8 캔버스 화소 칸이다', () => {
    const doc = newDoc(4, 4);
    paintCel(doc, 0, 0, ['R...']);
    const h = mount(doc, createPreviewPanel);
    byText(h.root, 'button', '4x').click();
    const canvas = previewCanvas();
    expect(canvasRows(canvas)).toEqual([
      'RRRRAAAABBBBBBBB',
      'RRRRAAAABBBBBBBB',
      'RRRRAAAABBBBBBBB',
      'RRRRAAAABBBBBBBB',
      'AAAAAAAABBBBBBBB',
      'AAAAAAAABBBBBBBB',
      'AAAAAAAABBBBBBBB',
      'AAAAAAAABBBBBBBB',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
      'BBBBBBBBAAAAAAAA',
    ]);
    // 단색으로 바꿨다가 체커보드 버튼으로 되돌린다
    byAttr(h.root, 'data-background', '#000000').click();
    byAttr(h.root, 'data-background', 'checker').click();
    expect(h.log[2]).toEqual({ type: 'preview.set', patch: { background: { kind: 'checker' } } });
    expect(canvas.pixel(8, 0)).toEqual(CHECKER_B);
    expect(byAttr(h.root, 'data-background', 'checker').classList.contains(UI_CLASSES.active)).toBe(true);
    expect(byAttr(h.root, 'data-background', '#000000').classList.contains(UI_CLASSES.active)).toBe(false);
  });

  it('1×1 문서도 배율대로 그린다', () => {
    const doc = newDoc(1, 1);
    paintCel(doc, 0, 0, ['G']);
    mount(doc, createPreviewPanel);
    expect(canvasRows(previewCanvas())).toEqual(['GG', 'GG']);
  });

  it('잘못된 배경 hex는 is-invalid·aria-invalid로 표시하고 액션을 보내지 않는다', () => {
    const h = mount(newDoc(2, 2), createPreviewPanel);
    const input = byName(h.root, 'preview-background');
    input.typeAndCommit('#08181');
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(h.log).toEqual([]);
    input.typeAndCommit('#081818');
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(false);
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(h.log).toEqual([{ type: 'preview.set', patch: { background: { kind: 'color', color: TEAL } } }]);
  });

  it('문서 화소가 바뀌면(live 알림 포함) 다시 그리고, 팔레트만 바뀌면 그리지 않는다', () => {
    const doc = newDoc(2, 2);
    const h = mount(doc, createPreviewPanel);
    byText(h.root, 'button', '1x').click();
    byAttr(h.root, 'data-background', '#ffffff').click();
    const canvas = previewCanvas();
    expect(canvasRows(canvas)).toEqual(['WW', 'WW']);

    // 획 진행 중: 트랜잭션 셀을 고치고 live 알림
    const tx = h.store.history.beginTransaction('테스트 획');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 1, RED);
    h.store.notifyLivePixels();
    expect(canvasRows(canvas)).toEqual(['WW', 'WR']);
    tx.commit();
    expect(canvasRows(canvas)).toEqual(['WW', 'WR']);
    h.store.history.undo();
    expect(canvasRows(canvas)).toEqual(['WW', 'WW']);

    const draws = canvas.ctx.drawLog.length;
    const cmd = commandsApi.setPalette(doc, [RED]);
    if (cmd === null) throw new Error('팔레트 명령이 만들어지지 않았다');
    h.store.history.execute(cmd);
    expect(canvas.ctx.drawLog.length).toBe(draws);
  });

  it('멈춘 상태에서는 activeFrame을 보여 주고 currentFrame도 activeFrame이다', () => {
    const doc = docWithFrames(1, 1, 3, 100);
    paintCel(doc, 0, 0, ['R']);
    paintCel(doc, 0, 1, ['G']);
    paintCel(doc, 0, 2, ['W']);
    const h = mount(doc, (ctx) => createPreviewPanelWith(ctx, new FakeTimer()));
    expect(h.panel.currentFrame()).toBe(0);
    expect(canvasRows(previewCanvas())).toEqual(['RR', 'RR']);
    h.store.set({ activeFrame: 2 });
    expect(h.panel.currentFrame()).toBe(2);
    expect(canvasRows(previewCanvas())).toEqual(['WW', 'WW']);
  });
});

describe('미리보기 재생', () => {
  // 프레임 i의 화소 색. 캔버스 화소로 지금 보이는 프레임을 확인한다
  const FRAME_LEGEND: Legend = {
    '0': { r: 10, g: 0, b: 0, a: 255 },
    '1': { r: 20, g: 0, b: 0, a: 255 },
    '2': { r: 30, g: 0, b: 0, a: 255 },
    '3': { r: 40, g: 0, b: 0, a: 255 },
    '4': { r: 50, g: 0, b: 0, a: 255 },
    '5': { r: 60, g: 0, b: 0, a: 255 },
  };

  function sixFrameDoc(): PixelDocument {
    const doc = docWithFrames(1, 1, 6, 100);
    for (let i = 0; i < 6; i++) paintCel(doc, 0, i, [String(i)], FRAME_LEGEND);
    return doc;
  }

  function shownOnCanvas(): string {
    return canvasRows(previewCanvas(), FRAME_LEGEND)[0][0];
  }

  it('(브라우저) 프레임 6개·각 100ms에서 재생하면 1초 동안 currentFrame이 0부터 5까지 순서대로 바뀌고 다시 0으로 돌아온다', () => {
    const timer = new FakeTimer();
    const h = mount(sixFrameDoc(), (ctx) => createPreviewPanelWith(ctx, timer));
    byAttr(h.root, 'data-action', 'preview.togglePlay').click();
    expect(h.store.getState().preview.playing).toBe(true);

    const seq: number[] = [h.panel.currentFrame()];
    const mismatches: string[] = [];
    timer.advance(1000, 16, () => {
      const f = h.panel.currentFrame();
      if (seq[seq.length - 1] !== f) seq.push(f);
      // 캔버스에 보이는 프레임과 currentFrame이 같아야 한다
      if (shownOnCanvas() !== String(f)) mismatches.push(`${timer.time}: ${shownOnCanvas()} != ${f}`);
    });
    // 600ms가 한 바퀴다. 1000ms 시점은 400ms 위치라 4번 프레임이다
    expect(seq.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 0]);
    expect(seq).toEqual([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4]);
    expect(mismatches).toEqual([]);
  });

  it('(브라우저) 재생 중에도 activeFrame과 셀 데이터가 바뀌지 않는다', () => {
    const timer = new FakeTimer();
    const doc = sixFrameDoc();
    const h = mount(doc, (ctx) => createPreviewPanelWith(ctx, timer));
    h.store.set({ activeFrame: 2 });
    const before = allCelHashes(doc);
    const revision = h.store.getState().revision;
    byAttr(h.root, 'data-action', 'preview.togglePlay').click();

    const seen = new Set<number>();
    const active: number[] = [];
    timer.advance(1300, 16, () => {
      seen.add(h.panel.currentFrame());
      active.push(h.store.getState().activeFrame);
    });
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(active)).toEqual(new Set([2]));
    expect(allCelHashes(doc)).toEqual(before);
    expect(h.store.getState().revision).toBe(revision);
    expect(h.store.history.undoDepth()).toBe(0);
    // 재생 중 패널이 보낸 액션은 재생 버튼 하나뿐이다
    expect(h.log).toEqual([{ type: 'preview.togglePlay' }]);
  });

  it('정지하면 activeFrame을 보이고 반복을 멈추며, 다시 재생하면 경과 시간 0(첫 프레임)부터 시작한다', () => {
    const timer = new FakeTimer();
    const h = mount(sixFrameDoc(), (ctx) => createPreviewPanelWith(ctx, timer));
    const play = byAttr(h.root, 'data-action', 'preview.togglePlay');
    expect(play.textContent).toBe('재생');
    play.click();
    expect(play.textContent).toBe('정지');
    expect(play.getAttribute('aria-pressed')).toBe('true');
    timer.advance(350);
    expect(h.panel.currentFrame()).toBe(3);

    play.click();
    expect(h.store.getState().preview.playing).toBe(false);
    expect(h.panel.currentFrame()).toBe(0);
    expect(shownOnCanvas()).toBe('0');
    expect(timer.pendingCount).toBe(0);

    timer.advance(1000);
    play.click();
    expect(h.panel.currentFrame()).toBe(0);
    timer.advance(96);
    expect(h.panel.currentFrame()).toBe(0);
    timer.advance(16);
    expect(h.panel.currentFrame()).toBe(1);
    expect(shownOnCanvas()).toBe('1');
  });

  it('프레임 시간이 다르면 그 시간대로 넘어간다(100ms, 50ms)', () => {
    const timer = new FakeTimer();
    const doc = docWithFrames(1, 1, 2, 100);
    doc.frames[1].duration = 50;
    const h = mount(doc, (ctx) => createPreviewPanelWith(ctx, timer));
    byAttr(h.root, 'data-action', 'preview.togglePlay').click();
    timer.advance(120, 10);
    expect(h.panel.currentFrame()).toBe(1);
    timer.advance(40, 10);
    expect(h.panel.currentFrame()).toBe(0);
  });

  it('프레임이 하나뿐이면 재생 중에도 0번 프레임이다', () => {
    const timer = new FakeTimer();
    const h = mount(newDoc(1, 1), (ctx) => createPreviewPanelWith(ctx, timer));
    byAttr(h.root, 'data-action', 'preview.togglePlay').click();
    const seen = new Set<number>();
    timer.advance(500, 16, () => seen.add(h.panel.currentFrame()));
    expect([...seen]).toEqual([0]);
  });

  it('destroy하면 재생 반복을 멈추고 패널 요소를 떼어 낸다', () => {
    const timer = new FakeTimer();
    const h = mount(sixFrameDoc(), (ctx) => createPreviewPanelWith(ctx, timer));
    const canvas = previewCanvas();
    byAttr(h.root, 'data-action', 'preview.togglePlay').click();
    timer.advance(100);
    expect(timer.pendingCount).toBe(1);
    h.panel.destroy();
    expect(timer.pendingCount).toBe(0);
    expect(h.root.parent).toBeNull();
    expect(fakeDoc.getElementById(UI_ELEMENT_IDS.previewCanvas)).toBeNull();
    const draws = canvas.ctx.drawLog.length;
    timer.advance(1000);
    expect(canvas.ctx.drawLog.length).toBe(draws);
  });
});

// ─────────────────────────────────────────────────────────────
// 미리보기 CSS 크기(정수가 아닌 devicePixelRatio, 개정 3)
// ─────────────────────────────────────────────────────────────

/** 실수 비교: 차이가 1e-9 이하 */
function expectNear(actual: number, expected: number): void {
  expect(Math.abs(actual - expected), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(1e-9);
}

describe('미리보기 CSS 크기', () => {
  it('previewCssSize(64, 64, 1)과 previewCssSize(64, 64, 2)는 {width: 64, height: 64}다', () => {
    expect(previewCssSize(64, 64, 1)).toEqual({ width: 64, height: 64 });
    expect(previewCssSize(64, 64, 2)).toEqual({ width: 64, height: 64 });
    // 정수 dpr에서는 언제나 캔버스 크기와 같다(가로·세로가 다른 크기, 1×1, dpr 3)
    expect(previewCssSize(128, 32, 2)).toEqual({ width: 128, height: 32 });
    expect(previewCssSize(1, 1, 1)).toEqual({ width: 1, height: 1 });
    expect(previewCssSize(96, 48, 3)).toEqual({ width: 96, height: 48 });
  });

  it('previewCssSize(64, 64, 1.25)는 {width: 51.2, height: 51.2}이고, previewCssSize(64, 32, 1.5)는 width 128/1.5, height 64/1.5다(오차 1e-9 이내)', () => {
    const a = previewCssSize(64, 64, 1.25);
    expectNear(a.width, 51.2);
    expectNear(a.height, 51.2);
    // dpr 1.5는 r = 2: 64 × 2 ÷ 1.5 = 85.333…, 32 × 2 ÷ 1.5 = 42.666…
    const b = previewCssSize(64, 32, 1.5);
    expectNear(b.width, 85.33333333333333);
    expectNear(b.height, 42.666666666666664);
    // dpr 2.5는 r = 3: 64 × 3 ÷ 2.5 = 76.8
    const c = previewCssSize(64, 64, 2.5);
    expectNear(c.width, 76.8);
    expectNear(c.height, 76.8);
  });

  it('previewCssSize(64, 64, 0)과 dpr NaN은 {width: 64, height: 64}다', () => {
    expect(previewCssSize(64, 64, 0)).toEqual({ width: 64, height: 64 });
    expect(previewCssSize(64, 64, Number.NaN)).toEqual({ width: 64, height: 64 });
    // 유한한 양수가 아닌 값은 모두 1로 본다
    expect(previewCssSize(64, 64, -1.25)).toEqual({ width: 64, height: 64 });
    expect(previewCssSize(64, 64, Number.POSITIVE_INFINITY)).toEqual({ width: 64, height: 64 });
  });

  it('dpr 1, 1.25, 1.5, 1.75, 2, 2.5, 3 각각에서 previewCssSize(w, h, dpr).width × dpr ÷ w가 1 이상의 정수다(오차 1e-9 이내)', () => {
    // [dpr, 캔버스 화소 하나가 차지하는 장치 화소 수]
    const cases: readonly (readonly [number, number])[] = [
      [1, 1],
      [1.25, 1],
      [1.5, 2],
      [1.75, 2],
      [2, 2],
      [2.5, 3],
      [3, 3],
    ];
    // 캔버스 크기 = 문서 × 배율(1×1·1x, 16×24·1x, 32×32·2x, 48×24·2x, 64×64·4x)
    const sizes: readonly (readonly [number, number])[] = [
      [1, 1],
      [16, 24],
      [64, 64],
      [96, 48],
      [256, 256],
    ];
    for (const [dpr, perPixel] of cases) {
      for (const [w, h] of sizes) {
        const css = previewCssSize(w, h, dpr);
        const rw = (css.width * dpr) / w;
        const rh = (css.height * dpr) / h;
        expectNear(rw, perPixel);
        expectNear(rh, perPixel);
        expect(Math.round(rw)).toBeGreaterThanOrEqual(1);
        expect(Number.isInteger(Math.round(rw))).toBe(true);
      }
    }
  });

  it("가짜 캔버스로 만든 미리보기 패널에서 globalThis.devicePixelRatio가 1.25이고 32×32 문서·배율 2면 canvas.width는 64이고 canvas.style.width는 '51.2px'다", () => {
    setDpr(1.25);
    const h = mount(newDoc(32, 32), createPreviewPanel);
    expect(h.store.getState().preview.scale).toBe(2);
    const canvas = previewCanvas();
    expect([canvas.width, canvas.height]).toEqual([64, 64]);
    expect([canvas.style.width, canvas.style.height]).toEqual(['51.2px', '51.2px']);
    // 그리기는 캔버스 화소 단위 그대로다(CSS 크기와 관계없이 64×64로 확대해 그린다)
    expect(canvas.ctx.drawLog).toEqual([{ smoothing: false, dw: 64, dh: 64 }]);
    expect(canvas.style.imageRendering).toBe('pixelated');

    // 배율을 바꾸면 새 캔버스 크기로 다시 정한다: 128 × 1 ÷ 1.25
    byText(h.root, 'button', '4x').click();
    expect([canvas.width, canvas.height]).toEqual([128, 128]);
    expect([canvas.style.width, canvas.style.height]).toEqual(['102.4px', '102.4px']);
  });

  it('dpr 1·2 화면에서는 CSS 크기가 캔버스 크기와 같고, devicePixelRatio가 없으면(Node) 1로 본다', () => {
    const noDpr = mount(newDoc(32, 32), createPreviewPanel);
    expect(previewCanvas().style.width).toBe('64px');
    noDpr.panel.destroy();

    setDpr(2);
    const h = mount(newDoc(32, 16), createPreviewPanel);
    const canvas = previewCanvas();
    expect([canvas.width, canvas.height]).toEqual([64, 32]);
    expect([canvas.style.width, canvas.style.height]).toEqual(['64px', '32px']);
    h.panel.destroy();

    // 1×1 문서·배율 1, dpr 1.5: 1 × 2 ÷ 1.5
    setDpr(1.5);
    const one = mount(newDoc(1, 1), createPreviewPanel);
    byText(one.root, 'button', '1x').click();
    expect([previewCanvas().width, previewCanvas().style.width]).toEqual([1, '1.3333333333333333px']);
  });

  it('창 크기나 화면 배율이 바뀌면(window resize) CSS 크기를 다시 계산하고, destroy에서 리스너를 뗀다', () => {
    const win = new FakeWindowEvents();
    setDpr(1);
    const h = mount(newDoc(32, 32), createPreviewPanel);
    expect(win.count('resize')).toBe(1);
    const canvas = previewCanvas();
    expect(canvas.style.width).toBe('64px');

    // 브라우저 확대 125%: devicePixelRatio가 1.25가 되고 resize가 온다
    setDpr(1.25);
    win.fire('resize');
    expect([canvas.style.width, canvas.style.height]).toEqual(['51.2px', '51.2px']);
    // 캔버스 크기(화소 버퍼)는 그대로다
    expect([canvas.width, canvas.height]).toEqual([64, 64]);

    // 화면 배율 150%
    setDpr(1.5);
    win.fire('resize');
    expect(canvas.style.width).toBe('85.33333333333333px');

    h.panel.destroy();
    expect(win.count('resize')).toBe(0);
    setDpr(2);
    win.fire('resize');
    expect(canvas.style.width).toBe('85.33333333333333px');
  });
});

// ─────────────────────────────────────────────────────────────
// 효과 패널
// ─────────────────────────────────────────────────────────────

const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 };
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 };
const MAGENTA: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 };
const OFF_WHITE: RGBA = { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 };

describe('효과 패널 순수 함수', () => {
  it('범위 표시 문구: cel 현재 셀, layer 현재 레이어 전체 프레임, frame 현재 프레임 전체 레이어, all 전체', () => {
    expect(EFFECT_SCOPE_LABELS).toEqual({
      cel: '현재 셀',
      layer: '현재 레이어 전체 프레임',
      frame: '현재 프레임 전체 레이어',
      all: '전체',
    });
  });

  it('select 값 해석은 계약 값만 받는다', () => {
    expect(parseEffectScope('frame')).toBe('frame');
    expect(parseEffectScope('cels')).toBeNull();
    expect(parseOutlinePlacement('inside')).toBe('inside');
    expect(parseOutlinePlacement('')).toBeNull();
    expect(parseNeighborhood('8')).toBe(8);
    expect(parseNeighborhood('6')).toBeNull();
  });

  it('적용 액션은 효과 설정을 그대로 담고, 색 패치는 하위 객체를 통째로 만든다', () => {
    const effects: EffectSettings = {
      outline: { placement: 'inside', neighbors: 8, color: CYAN },
      replace: { from: CYAN, to: MAGENTA },
      scope: 'layer',
    };
    expect(outlineApplyAction(effects)).toEqual({
      type: 'outline.apply',
      options: { placement: 'inside', neighbors: 8, color: { r: 8, g: 248, b: 248, a: 255 } },
      scope: 'layer',
    });
    expect(colorReplaceAction(effects)).toEqual({
      type: 'colorReplace.apply',
      from: { r: 8, g: 248, b: 248, a: 255 },
      to: { r: 200, g: 8, b: 248, a: 255 },
      scope: 'layer',
    });
    expect(effectsColorPatch(effects, 'replaceTo', BLACK)).toEqual({ replace: { from: CYAN, to: BLACK } });
    expect(effectsColorPatch(effects, 'outline', BLACK)).toEqual({
      outline: { placement: 'inside', neighbors: 8, color: BLACK },
    });
  });
});

describe('효과 패널', () => {
  it('(브라우저) 외곽선 적용 버튼은 같은 설정의 outline.apply 액션과 같은 결과(celHash)를 낸다', () => {
    const h = mount(newDoc(8, 8), createEffectsPanel);
    const apply = byAttr(h.root, 'data-action', 'outline.apply');
    expect(apply.textContent).toBe('외곽선 적용');

    // 기본 설정(바깥쪽, 4이웃, #080808, 현재 셀)
    apply.click();
    expect(h.log).toEqual([
      { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: BLACK }, scope: 'cel' },
    ]);

    // 화면의 입력으로 설정을 바꾸면 effects.set으로 저장되고, 버튼은 바뀐 설정 그대로 보낸다
    const placement = selectByName(h.root, 'outline-placement');
    placement.value = 'inside';
    placement.fire('change');
    const neighbors = selectByName(h.root, 'outline-neighbors');
    neighbors.value = '8';
    neighbors.fire('change');
    byName(h.root, 'outline-color').typeAndCommit('#08F8F8');
    const scope = selectByName(h.root, 'outline-scope');
    scope.value = 'all';
    scope.fire('change');
    expect(h.store.getState().effects).toEqual({
      outline: { placement: 'inside', neighbors: 8, color: CYAN },
      replace: { from: CYAN, to: MAGENTA },
      scope: 'all',
    });
    h.log.length = 0;
    apply.click();
    expect(h.log).toEqual([
      { type: 'outline.apply', options: { placement: 'inside', neighbors: 8, color: CYAN }, scope: 'all' },
    ]);
    // 화면 값은 저장된 설정을 보인다(입력한 대문자 hex는 소문자 표기로)
    expect(byName(h.root, 'outline-color').value).toBe('#08f8f8');
    expect(placement.value).toBe('inside');
    expect(neighbors.value).toBe('8');
  });

  it('외곽선 색의 주 색 버튼은 클릭 시점의 주 색을 외곽선 색으로 저장한다', () => {
    const h = mount(newDoc(4, 4), createEffectsPanel);
    h.store.set({ primary: { r: 1, g: 2, b: 3, a: 255 } });
    const button = find(
      h.root,
      (e) => e.getAttribute('data-color-field') === 'outline' && e.getAttribute('data-color-source') === 'primary',
      '외곽선 주 색 버튼',
    );
    expect(button.textContent).toBe('주 색');
    button.click();
    expect(h.log).toEqual([
      { type: 'effects.set', patch: { outline: { placement: 'outside', neighbors: 4, color: { r: 1, g: 2, b: 3, a: 255 } } } },
    ]);
    expect(byName(h.root, 'outline-color').value).toBe('#010203');
  });

  it('색 교체: 바꿀 색·새 색에 주 색·보조 색 버튼이 있고 색 교체 버튼은 저장된 설정으로 colorReplace.apply를 보낸다', () => {
    const h = mount(newDoc(4, 4), createEffectsPanel);
    const source = (field: string, src: string): FakeElement =>
      find(
        h.root,
        (e) => e.getAttribute('data-color-field') === field && e.getAttribute('data-color-source') === src,
        `${field} ${src}`,
      );
    expect(source('replaceFrom', 'primary').textContent).toBe('주 색');
    expect(source('replaceFrom', 'secondary').textContent).toBe('보조 색');
    expect(source('replaceTo', 'primary').textContent).toBe('주 색');
    expect(source('replaceTo', 'secondary').textContent).toBe('보조 색');

    // 기본 주 색 #080808, 보조 색 #f8f8f8
    source('replaceFrom', 'primary').click();
    source('replaceTo', 'secondary').click();
    const replace = byAttr(h.root, 'data-action', 'colorReplace.apply');
    expect(replace.textContent).toBe('색 교체');
    replace.click();
    expect(h.log[h.log.length - 1]).toEqual({ type: 'colorReplace.apply', from: BLACK, to: OFF_WHITE, scope: 'cel' });

    byName(h.root, 'replace-from').typeAndCommit('#08f8f8');
    byName(h.root, 'replace-to').typeAndCommit('#c808f8');
    const scope = selectByName(h.root, 'replace-scope');
    scope.value = 'frame';
    scope.fire('change');
    replace.click();
    expect(h.log[h.log.length - 1]).toEqual({ type: 'colorReplace.apply', from: CYAN, to: MAGENTA, scope: 'frame' });
  });

  it('두 범위 선택은 같은 범위 설정을 보이고 표시 문구는 계약 범위 순서대로다', () => {
    const h = mount(newDoc(4, 4), createEffectsPanel);
    const outlineScope = selectByName(h.root, 'outline-scope');
    const replaceScope = selectByName(h.root, 'replace-scope');
    const labels = ['현재 셀', '현재 레이어 전체 프레임', '현재 프레임 전체 레이어', '전체'];
    expect(outlineScope.optionTexts()).toEqual(labels);
    expect(replaceScope.optionTexts()).toEqual(labels);
    expect([outlineScope.value, replaceScope.value]).toEqual(['cel', 'cel']);
    outlineScope.value = 'layer';
    outlineScope.fire('change');
    expect(h.log).toEqual([{ type: 'effects.set', patch: { scope: 'layer' } }]);
    expect(replaceScope.value).toBe('layer');
  });

  it('잘못된 hex는 저장하지 않고 is-invalid로 표시하며, 관계없는 알림은 입력 중인 글자를 건드리지 않는다', () => {
    const h = mount(newDoc(4, 4), createEffectsPanel);
    const input = byName(h.root, 'outline-color');
    input.typeAndCommit('zz');
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(h.log).toEqual([]);

    // 입력 중(change 전)에 관계없는 상태가 바뀌어도 입력칸 글자는 그대로다
    input.value = '#abc';
    h.store.set({ hover: { x: 1, y: 1 } });
    expect(input.value).toBe('#abc');

    input.fire('change');
    expect(h.log).toEqual([
      { type: 'effects.set', patch: { outline: { placement: 'outside', neighbors: 4, color: { r: 0xaa, g: 0xbb, b: 0xcc, a: 255 } } } },
    ]);
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(false);
    expect(input.value).toBe('#aabbcc');
  });
});

describe('hex 입력칸 표기 정규화', () => {
  it("효과 패널 외곽선 색 입력칸에 저장된 값과 같은 색 '#08F8F8'을 넣고 확정하면 입력칸 값이 '#08f8f8'이 된다", () => {
    const h = mount(newDoc(4, 4), createEffectsPanel);
    const s = h.store.getState();
    h.store.set({ effects: { ...s.effects, outline: { ...s.effects.outline, color: CYAN } } });
    const input = byName(h.root, 'outline-color');
    expect(input.value).toBe('#08f8f8');

    const effectsChanges = countChanges(h.store, 'effects');
    input.typeAndCommit('#08F8F8');
    expect(input.value).toBe('#08f8f8');
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(false);
    // 같은 색이라 저장소는 알리지 않는다. 그래도 입력칸 표기는 바뀌어야 한다
    expect(effectsChanges()).toBe(0);
    expect(h.log).toEqual([{ type: 'effects.set', patch: { outline: { placement: 'outside', neighbors: 4, color: CYAN } } }]);
    expect(h.store.getState().effects.outline.color).toEqual(CYAN);
  });

  it('바꿀 색·새 색 입력칸도 확정하면 colorApi.toHex 표기가 된다(같은 색, 앞뒤 공백, 줄임 표기, 알파)', () => {
    // 기본값: 바꿀 색 #08f8f8, 새 색 #c808f8
    const h = mount(newDoc(4, 4), createEffectsPanel);
    const from = byName(h.root, 'replace-from');
    const to = byName(h.root, 'replace-to');
    const effectsChanges = countChanges(h.store, 'effects');

    from.typeAndCommit(' #08F8F8 ');
    expect(from.value).toBe('#08f8f8');
    to.typeAndCommit('#C808F8');
    expect(to.value).toBe('#c808f8');
    expect(effectsChanges()).toBe(0);

    // 다른 색은 저장되고 같은 표기로 보인다
    to.typeAndCommit('#FFF');
    expect(to.value).toBe('#ffffff');
    to.typeAndCommit('#C808F880');
    expect(to.value).toBe('#c808f880');
    expect(h.store.getState().effects.replace).toEqual({ from: CYAN, to: { r: 0xc8, g: 0x08, b: 0xf8, a: 0x80 } });

    // 잘못된 값은 지금처럼 그대로 두고 오류로 표시한다
    to.typeAndCommit('#C808F');
    expect(to.value).toBe('#C808F');
    expect(to.classList.contains(UI_CLASSES.invalid)).toBe(true);
  });

  it('미리보기 배경 hex 입력칸도 저장된 값과 같은 색을 확정하면 colorApi.toHex 표기가 된다', () => {
    const h = mount(newDoc(2, 2), createPreviewPanel);
    const input = byName(h.root, 'preview-background');
    byAttr(h.root, 'data-background', '#ffffff').click();
    expect(input.value).toBe('#ffffff');

    const previewChanges = countChanges(h.store, 'preview');
    input.typeAndCommit('#FFF');
    expect(input.value).toBe('#ffffff');
    input.typeAndCommit(' #FFFFFF ');
    expect(input.value).toBe('#ffffff');
    expect(previewChanges()).toBe(0);

    input.typeAndCommit('#08181880');
    expect(input.value).toBe('#08181880');
    expect(h.store.getState().preview.background).toEqual({ kind: 'color', color: { r: 8, g: 24, b: 24, a: 0x80 } });

    input.typeAndCommit('#0818');
    expect(input.value).toBe('#0818');
    expect(input.classList.contains(UI_CLASSES.invalid)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// CSS 파일 검색
// ─────────────────────────────────────────────────────────────

describe('preview.css', () => {
  const css = readFileSync(new URL('./preview.css', import.meta.url), 'utf8');
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

  it("preview.css에서 var(--…)로 쓰는 이름은 모두 계약 UI_THEME_VARS의 키이고, preview.css에 '--pxe-'로 시작하는 변수 정의(이름: 값)가 없다(파일 검색으로 확인)", () => {
    const used = [...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    const keys = new Set(Object.keys(UI_THEME_VARS));
    expect(used.filter((n) => !keys.has(n))).toEqual([]);
    const definitions = [...css.matchAll(/(^|[\s;{])(--pxe-[A-Za-z0-9_-]*)\s*:/g)].map((m) => m[2]);
    expect(definitions).toEqual([]);
  });

  it('preview.css는 색 값을 직접 쓰지 않는다(hex·rgb·hsl 없음)', () => {
    expect(code.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
    expect(code.match(/\b(rgba?|hsla?)\(/g)).toBeNull();
  });

  it("두 패널 파일이 './preview.css'를 import한다", () => {
    for (const file of ['./preview-panel.ts', './effects-panel.ts']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src).toMatch(/^import '\.\/preview\.css';$/m);
    }
  });
});
