// QA 확인용 테스트(ui-preview-effects 1회차). 소스를 고치지 않고, 같은 웨이브의 실제 actionsApi를 디스패치로 연결해
// 패널 버튼이 실제 액션 처리기와 함께 수용 기준을 만족하는지 확인한다.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { colorApi } from '../../src/core/color';
import { commandsApi } from '../../src/core/commands';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import type { Action, CoreAction, EditorStore, PixelDocument, RGBA } from '../../src/core/types';
import { createEffectsPanel } from '../../src/ui/effects-panel';
import { createPreviewPanelWith } from '../../src/ui/preview-panel';
import type { PreviewTimer } from '../../src/ui/preview-panel';
import { UI_ELEMENT_IDS } from '../../src/ui/types';
import type { Dispatch, Panel, PanelContext } from '../../src/ui/types';

type L = (ev: { type: string }) => void;

class El {
  readonly tagName: string;
  readonly children: El[] = [];
  parent: El | null = null;
  readonly classes = new Set<string>();
  readonly classList = {
    add: (...n: string[]) => n.forEach((x) => this.classes.add(x)),
    remove: (...n: string[]) => n.forEach((x) => this.classes.delete(x)),
    toggle: (n: string, f?: boolean) => {
      const on = f ?? !this.classes.has(n);
      if (on) this.classes.add(n);
      else this.classes.delete(n);
      return on;
    },
    contains: (n: string) => this.classes.has(n),
  };
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, L[]>();
  id = '';
  title = '';
  type = '';
  name = '';
  placeholder = '';
  autocomplete = '';
  spellcheck = true;
  text = '';
  protected v = '';
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get value(): string {
    return this.v;
  }
  set value(x: string) {
    this.v = String(x);
  }
  set className(x: string) {
    this.classes.clear();
    x.split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c));
  }
  get className(): string {
    return [...this.classes].join(' ');
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(x: string) {
    this.children.length = 0;
    this.text = x;
  }
  setAttribute(n: string, x: string): void {
    this.attrs.set(n, String(x));
  }
  getAttribute(n: string): string | null {
    return this.attrs.get(n) ?? null;
  }
  removeAttribute(n: string): void {
    this.attrs.delete(n);
  }
  appendChild(c: El): El {
    c.remove();
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...c: El[]): void {
    c.forEach((x) => this.appendChild(x));
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  addEventListener(t: string, f: L): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]);
  }
  fire(t: string): void {
    for (const f of this.listeners.get(t) ?? []) f({ type: t });
  }
}

class Sel extends El {
  private chosen: string | null = null;
  override get value(): string {
    if (this.chosen !== null) return this.chosen;
    return this.children.find((c) => c.tagName === 'OPTION')?.value ?? '';
  }
  override set value(x: string) {
    this.chosen = this.children.some((c) => c.tagName === 'OPTION' && c.value === x) ? x : '';
  }
}

class Ctx {
  imageSmoothingEnabled = true;
  fillStyle = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  constructor(private readonly c: Cv) {}
  private rect(x: number, y: number, w: number, h: number, fn: (i: number, px: number, py: number) => void): void {
    for (let py = Math.max(0, y); py < Math.min(this.c.height, y + h); py++)
      for (let px = Math.max(0, x); px < Math.min(this.c.width, x + w); px++) fn((py * this.c.width + px) * 4, px, py);
  }
  private over(i: number, s: RGBA): void {
    const d = this.c.px;
    const sa = s.a / 255;
    if (sa <= 0) return;
    const da = d[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    d[i] = Math.round((s.r * sa + d[i] * da * (1 - sa)) / oa);
    d[i + 1] = Math.round((s.g * sa + d[i + 1] * da * (1 - sa)) / oa);
    d[i + 2] = Math.round((s.b * sa + d[i + 2] * da * (1 - sa)) / oa);
    d[i + 3] = Math.round(oa * 255);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.rect(x, y, w, h, (i) => this.c.px.fill(0, i, i + 4));
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const col = colorApi.parseHex(this.fillStyle);
    if (!col) throw new Error(this.fillStyle);
    this.rect(x, y, w, h, (i) => this.over(i, col));
  }
  createImageData(w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, dx: number, dy: number): void {
    this.rect(dx, dy, img.width, img.height, (i, px, py) => {
      const s = ((py - dy) * img.width + (px - dx)) * 4;
      this.c.px.set(img.data.subarray(s, s + 4), i);
    });
  }
  drawImage(src: Cv, dx: number, dy: number, dw: number, dh: number): void {
    if (this.imageSmoothingEnabled) throw new Error('보간이 켜진 상태로 drawImage');
    this.rect(dx, dy, dw, dh, (i, px, py) => {
      const sx = Math.floor(((px - dx) * src.width) / dw);
      const sy = Math.floor(((py - dy) * src.height) / dh);
      const s = (sy * src.width + sx) * 4;
      this.over(i, { r: src.px[s], g: src.px[s + 1], b: src.px[s + 2], a: src.px[s + 3] });
    });
  }
}

class Cv extends El {
  private w = 300;
  private h = 150;
  px = new Uint8ClampedArray(300 * 150 * 4);
  readonly ctx = new Ctx(this);
  get width(): number {
    return this.w;
  }
  set width(x: number) {
    this.w = x;
    this.reset();
  }
  get height(): number {
    return this.h;
  }
  set height(x: number) {
    this.h = x;
    this.reset();
  }
  private reset(): void {
    this.px = new Uint8ClampedArray(this.w * this.h * 4);
    this.ctx.imageSmoothingEnabled = true;
  }
  getContext(k: string): Ctx | null {
    return k === '2d' ? this.ctx : null;
  }
  pixel(x: number, y: number): RGBA {
    const i = (y * this.w + x) * 4;
    return { r: this.px[i], g: this.px[i + 1], b: this.px[i + 2], a: this.px[i + 3] };
  }
}

class Doc {
  readonly body = new El('body');
  readonly made: El[] = [];
  createElement(t: string): El {
    const e = t === 'canvas' ? new Cv(t) : t === 'select' ? new Sel(t) : new El(t);
    this.made.push(e);
    return e;
  }
  getElementById(id: string): El | null {
    const walk = (e: El): El | null => (e.id === id ? e : e.children.map(walk).find((x) => x !== null) ?? null);
    return walk(this.body);
  }
}

let fake = new Doc();
beforeEach(() => {
  fake = new Doc();
  Object.defineProperty(globalThis, 'document', { value: fake, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
});

function all(root: El): El[] {
  return [root, ...root.children.flatMap(all)];
}
function one(root: El, pred: (e: El) => boolean): El {
  const f = all(root).filter(pred);
  if (f.length !== 1) throw new Error(`요소 ${f.length}개`);
  return f[0];
}

/** 실제 actionsApi로 처리하는 디스패치. main.ts처럼 저장소 알림마다 패널 update를 부른다 */
function mountReal<P extends Panel>(doc: PixelDocument, make: (ctx: PanelContext) => P) {
  const store = storeApi.create(doc);
  const log: { action: Action; ok: boolean; message?: string }[] = [];
  const dispatch: Dispatch = (action) => {
    const r = actionsApi.apply(store, action as CoreAction);
    log.push({ action, ok: r.ok, message: r.message });
    return r;
  };
  const panel = make({ store, dispatch });
  store.subscribe((c) => panel.update(store.getState(), c));
  panel.update(store.getState(), null);
  const root = fake.made.find((e) => Object.is(e, panel.el));
  if (!root) throw new Error('root');
  fake.body.appendChild(root);
  return { store, log, panel, root };
}

class Timer implements PreviewTimer {
  time = 5000;
  private id = 1;
  readonly pending = new Map<number, () => void>();
  now(): number {
    return this.time;
  }
  request(cb: () => void): number {
    this.pending.set(this.id, cb);
    return this.id++;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  advance(ms: number, step: number, each?: () => void): void {
    const end = this.time + ms;
    while (this.time < end) {
      this.time = Math.min(end, this.time + step);
      const cbs = [...this.pending.values()];
      this.pending.clear();
      cbs.forEach((c) => c());
      each?.();
    }
  }
}

const INK: RGBA = { r: 200, g: 120, b: 40, a: 255 };

/** 12×12, 레이어 2개, 프레임 2개. 각 셀에 서로 다른 사각형을 그린다 */
function shapeDoc(): PixelDocument {
  const doc = documentApi.create({ width: 12, height: 12 });
  commandsApi.addFrame(doc, 1, 100).apply(doc);
  const add = commandsApi.addLayer(doc, doc.layers.length, '레이어 2');
  add.apply(doc);
  for (let li = 0; li < doc.layers.length; li++) {
    for (let fi = 0; fi < doc.frames.length; fi++) {
      const cel = documentApi.celAt(doc, li, fi);
      for (let y = 3 + fi; y < 8 + fi; y++) for (let x = 3 + li; x < 7 + li; x++) bufferApi.set(cel, x, y, INK);
    }
  }
  return doc;
}

function hashes(doc: PixelDocument): string[] {
  return doc.layers.flatMap((l) => doc.frames.map((f) => bufferApi.hash(documentApi.getCel(doc, l.id, f.id))));
}

describe('ui-preview-effects 확인: 외곽선 적용 버튼 = outline.apply 액션(celHash)', () => {
  it('UI로 설정 후 버튼 2회(안쪽 검정 all → 바깥쪽 시안 layer) 결과가 같은 설정의 actionsApi 직접 호출 결과와 같다', () => {
    const docA = shapeDoc();
    const docB = shapeDoc();
    expect(hashes(docA)).toEqual(hashes(docB));

    const h = mountReal(docA, createEffectsPanel);
    const sel = (n: string) => {
      const e = one(h.root, (x) => x.name === n);
      if (!(e instanceof Sel)) throw new Error(n);
      return e;
    };
    const apply = one(h.root, (x) => x.getAttribute('data-action') === 'outline.apply');

    // 1차: 안쪽, 8이웃, #080808, 전체
    sel('outline-placement').value = 'inside';
    sel('outline-placement').fire('change');
    sel('outline-neighbors').value = '8';
    sel('outline-neighbors').fire('change');
    const color = one(h.root, (x) => x.name === 'outline-color');
    color.value = '#080808';
    color.fire('input');
    color.fire('change');
    sel('outline-scope').value = 'all';
    sel('outline-scope').fire('change');
    apply.fire('click');

    // 2차: 바깥쪽, 4이웃, #08f8f8, 현재 레이어 전체 프레임
    sel('outline-placement').value = 'outside';
    sel('outline-placement').fire('change');
    sel('outline-neighbors').value = '4';
    sel('outline-neighbors').fire('change');
    color.value = '#08F8F8';
    color.fire('input');
    color.fire('change');
    sel('replace-scope').value = 'layer'; // 두 범위 select는 같은 설정을 쓴다
    sel('replace-scope').fire('change');
    apply.fire('click');

    expect(h.log.filter((e) => !e.ok)).toEqual([]);
    const applied = h.log.filter((e) => e.action.type === 'outline.apply').map((e) => e.action);
    expect(applied).toEqual([
      { type: 'outline.apply', options: { placement: 'inside', neighbors: 8, color: { r: 8, g: 8, b: 8, a: 255 } }, scope: 'all' },
      { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 248, b: 248, a: 255 } }, scope: 'layer' },
    ]);

    // 같은 설정의 액션을 다른 저장소(기본 effects)에 직접 보낸다
    const storeB = storeApi.create(docB);
    const r1 = actionsApi.apply(storeB, {
      type: 'outline.apply',
      options: { placement: 'inside', neighbors: 8, color: { r: 8, g: 8, b: 8, a: 255 } },
      scope: 'all',
    });
    const r2 = actionsApi.apply(storeB, {
      type: 'outline.apply',
      options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 248, b: 248, a: 255 } },
      scope: 'layer',
    });
    expect([r1.ok, r2.ok]).toEqual([true, true]);
    expect(hashes(docA)).toEqual(hashes(docB));
    expect(hashes(docA)).not.toEqual(hashes(shapeDoc()));
    expect(h.store.history.undoDepth()).toBe(storeB.history.undoDepth());
    expect(h.store.history.undoDepth()).toBe(2);
  });

  it('색 교체 버튼도 같은 설정의 colorReplace.apply와 같은 결과다', () => {
    const docA = shapeDoc();
    const docB = shapeDoc();
    const h = mountReal(docA, createEffectsPanel);
    const from = one(h.root, (x) => x.name === 'replace-from');
    const to = one(h.root, (x) => x.name === 'replace-to');
    from.value = '#c87828';
    from.fire('change');
    to.value = '#c808f8';
    to.fire('change');
    const scope = one(h.root, (x) => x.name === 'replace-scope');
    scope.value = 'frame';
    scope.fire('change');
    one(h.root, (x) => x.getAttribute('data-action') === 'colorReplace.apply').fire('click');
    expect(h.log.filter((e) => !e.ok)).toEqual([]);
    const storeB = storeApi.create(docB);
    actionsApi.apply(storeB, { type: 'colorReplace.apply', from: { r: 200, g: 120, b: 40, a: 255 }, to: { r: 200, g: 8, b: 248, a: 255 }, scope: 'frame' });
    expect(hashes(docA)).toEqual(hashes(docB));
    expect(hashes(docA)).not.toEqual(hashes(shapeDoc()));
  });
});

describe('ui-preview-effects 확인: 미리보기 + 실제 actionsApi', () => {
  function canvas(): Cv {
    const c = fake.getElementById(UI_ELEMENT_IDS.previewCanvas);
    if (!(c instanceof Cv)) throw new Error('canvas');
    return c;
  }

  it('32×32·배율 2 → 64×64, pixelated, smoothing false. #081818 입력 후 투명 화소 위치가 (8,24,24)', () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    bufferApi.set(documentApi.celAt(doc, 0, 0), 0, 0, INK);
    const h = mountReal(doc, (ctx) => createPreviewPanelWith(ctx, new Timer()));
    const c = canvas();
    expect([c.width, c.height, c.style.imageRendering, c.ctx.imageSmoothingEnabled]).toEqual([64, 64, 'pixelated', false]);
    const hex = one(h.root, (x) => x.name === 'preview-background');
    hex.value = '#081818';
    hex.fire('input');
    hex.fire('change');
    expect(h.log.map((e) => [e.action.type, e.ok])).toEqual([['preview.set', true]]);
    expect(c.pixel(2, 0)).toEqual({ r: 8, g: 24, b: 24, a: 255 });
    expect(c.pixel(63, 63)).toEqual({ r: 8, g: 24, b: 24, a: 255 });
    expect(c.pixel(1, 1)).toEqual(INK);
    // 4x로 바꿔도 smoothing은 false로 다시 지정된다(크기 대입이 true로 되돌린다)
    one(h.root, (x) => x.getAttribute('data-scale') === '4').fire('click');
    expect([c.width, c.height, c.ctx.imageSmoothingEnabled]).toEqual([128, 128, false]);
  });

  it('6프레임·100ms 재생(실제 togglePlay): 0..5→0 순서, activeFrame·셀·revision 불변, 정지 시 activeFrame 표시', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    doc.frames[0].duration = 100;
    while (doc.frames.length < 6) commandsApi.addFrame(doc, doc.frames.length, 100).apply(doc);
    for (let i = 0; i < 6; i++) bufferApi.set(documentApi.celAt(doc, 0, i), 0, 0, { r: 10 * (i + 1), g: 0, b: 0, a: 255 });
    const timer = new Timer();
    const h = mountReal(doc, (ctx) => createPreviewPanelWith(ctx, timer));
    h.store.set({ activeFrame: 3 });
    const before = hashes(doc);
    const rev = h.store.getState().revision;
    one(h.root, (x) => x.getAttribute('data-action') === 'preview.togglePlay').fire('click');
    expect(h.store.getState().preview.playing).toBe(true);
    const seq = [h.panel.currentFrame()];
    const shownMismatch: number[] = [];
    timer.advance(1000, 16, () => {
      const f = h.panel.currentFrame();
      if (seq[seq.length - 1] !== f) seq.push(f);
      if (canvas().pixel(0, 0).r !== 10 * (f + 1)) shownMismatch.push(timer.time);
    });
    expect(seq.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 0]);
    expect(shownMismatch).toEqual([]);
    expect(h.store.getState().activeFrame).toBe(3);
    expect(h.store.getState().revision).toBe(rev);
    expect(hashes(doc)).toEqual(before);
    one(h.root, (x) => x.getAttribute('data-action') === 'preview.togglePlay').fire('click');
    expect(h.panel.currentFrame()).toBe(3);
    expect(canvas().pixel(0, 0).r).toBe(40);
    expect(timer.pending.size).toBe(0);
  });

  it('재생 중 프레임 삭제·문서 교체(프레임 수 감소)에도 예외 없이 범위 안 프레임을 보인다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    while (doc.frames.length < 6) commandsApi.addFrame(doc, doc.frames.length, 100).apply(doc);
    for (const f of doc.frames) f.duration = 100;
    const timer = new Timer();
    const h = mountReal(doc, (ctx) => createPreviewPanelWith(ctx, timer));
    actionsApi.apply(h.store, { type: 'preview.togglePlay' });
    timer.advance(550, 16);
    expect(h.panel.currentFrame()).toBe(5);
    const r = actionsApi.apply(h.store, { type: 'frame.remove', index: 5 });
    expect(r.ok).toBe(true);
    expect(h.panel.currentFrame()).toBeLessThan(5);
    timer.advance(300, 16);
    expect(h.panel.currentFrame()).toBeLessThan(5);

    const small = documentApi.create({ width: 3, height: 1 });
    h.store.replaceDocument(small);
    expect(() => timer.advance(200, 16)).not.toThrow();
    const c = canvas();
    const scale = h.store.getState().preview.scale;
    expect([c.width, c.height]).toEqual([3 * scale, 1 * scale]);
    expect(h.panel.currentFrame()).toBe(0);
  });
});
