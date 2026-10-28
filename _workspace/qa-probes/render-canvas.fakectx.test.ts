// render-canvas 항목 검증용 확인 테스트(QA).
// 브라우저 없이 rendererApi.create → syncSize → render 경로를 실제로 실행한다.
// 가짜 캔버스·2D 컨텍스트는 호출을 기록하고, 브라우저처럼 width·height를 대입하면 컨텍스트 상태(imageSmoothingEnabled 등)를 기본값으로 되돌린다.
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { historyApi } from '../../src/core/history';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
} from '../../src/core/types';
import type { EditorState, PixelDocument } from '../../src/core/types';
import { rendererApi } from '../../src/render/renderer';

type Call = { op: string; args: unknown[]; st: Record<string, unknown> };

const DEFAULTS = {
  imageSmoothingEnabled: true,
  fillStyle: '#000000',
  strokeStyle: '#000000',
  globalAlpha: 1,
  globalCompositeOperation: 'source-over',
  lineWidth: 1,
  lineDashOffset: 0,
};

class FakeCtx {
  calls: Call[] = [];
  st: Record<string, unknown> = { ...DEFAULTS, tx: 0, ty: 0 };
  stack: Record<string, unknown>[] = [];
  smoothingWrites: boolean[] = [];
  constructor(public canvas: FakeCanvas) {}
  reset(): void {
    this.st = { ...DEFAULTS, tx: 0, ty: 0 };
    this.stack = [];
  }
  private rec(op: string, args: unknown[]): void {
    this.calls.push({ op, args, st: { ...this.st } });
  }
  get imageSmoothingEnabled(): boolean {
    return this.st.imageSmoothingEnabled as boolean;
  }
  set imageSmoothingEnabled(v: boolean) {
    this.smoothingWrites.push(v);
    this.st.imageSmoothingEnabled = v;
  }
  get fillStyle(): unknown { return this.st.fillStyle; }
  set fillStyle(v: unknown) { this.st.fillStyle = v; }
  get strokeStyle(): unknown { return this.st.strokeStyle; }
  set strokeStyle(v: unknown) { this.st.strokeStyle = v; }
  get globalAlpha(): number { return this.st.globalAlpha as number; }
  set globalAlpha(v: number) { this.st.globalAlpha = v; }
  get globalCompositeOperation(): unknown { return this.st.globalCompositeOperation; }
  set globalCompositeOperation(v: unknown) { this.st.globalCompositeOperation = v; }
  get lineWidth(): number { return this.st.lineWidth as number; }
  set lineWidth(v: number) { this.st.lineWidth = v; }
  get lineDashOffset(): number { return this.st.lineDashOffset as number; }
  set lineDashOffset(v: number) { this.st.lineDashOffset = v; }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.st.tx = e;
    this.st.ty = f;
    this.rec('setTransform', [a, b, c, d, e, f]);
  }
  translate(x: number, y: number): void {
    this.st.tx = (this.st.tx as number) + x;
    this.st.ty = (this.st.ty as number) + y;
    this.rec('translate', [x, y]);
  }
  save(): void { this.stack.push({ ...this.st }); this.rec('save', []); }
  restore(): void { const s = this.stack.pop(); if (s) this.st = s; this.rec('restore', []); }
  fillRect(...a: number[]): void { this.rec('fillRect', a); }
  strokeRect(...a: number[]): void { this.rec('strokeRect', a); }
  beginPath(): void { this.rec('beginPath', []); }
  rect(...a: number[]): void { this.rec('rect', a); }
  fill(): void { this.rec('fill', []); }
  setLineDash(a: number[]): void { this.rec('setLineDash', [a]); }
  drawImage(...a: unknown[]): void { this.rec('drawImage', a); }
  createPattern(src: unknown, rep: string): unknown { this.rec('createPattern', [rep]); return { kind: 'pattern', src }; }
  createImageData(w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number): void {
    this.rec('putImageData', [{ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) }, x, y]);
  }
  getImageData(): never { throw new Error('getImageData 호출 금지'); }
}

class FakeCanvas {
  style: Record<string, string> = {};
  private w = 300;
  private h = 150;
  ctx: FakeCtx;
  clientWidth = 400;
  clientHeight = 300;
  constructor(public ownerDocument: FakeDoc, public name: string) {
    this.ctx = new FakeCtx(this);
  }
  get width(): number { return this.w; }
  // 브라우저처럼 크기를 대입하면 컨텍스트 상태가 기본값으로 돌아간다
  set width(v: number) { this.w = v; this.ctx.reset(); }
  get height(): number { return this.h; }
  set height(v: number) { this.h = v; this.ctx.reset(); }
  getContext(kind: string): FakeCtx | null { return kind === '2d' ? this.ctx : null; }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }
}

class FakeDoc {
  created: FakeCanvas[] = [];
  defaultView = { devicePixelRatio: 2 };
  createElement(tag: string): FakeCanvas {
    if (tag !== 'canvas') throw new Error(tag);
    const c = new FakeCanvas(this, `aux${this.created.length}`);
    this.created.push(c);
    return c;
  }
}

function makeDoc(w: number, h: number, frames: number): PixelDocument {
  const doc = documentApi.create({ width: w, height: h });
  for (let f = 2; f <= frames; f++) {
    doc.frames.push({ id: `f${f}`, duration: 100 });
    for (const layer of doc.layers) layer.cels.set(`f${f}`, bufferApi.create(w, h));
  }
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

function state(doc: PixelDocument, patch: Partial<EditorState> = {}): EditorState {
  return {
    doc,
    tool: 'pen',
    toolOptions: DEFAULT_TOOL_OPTIONS,
    primary: DEFAULT_PRIMARY,
    secondary: DEFAULT_SECONDARY,
    activeLayerId: doc.layers[doc.layers.length - 1].id,
    activeFrame: 0,
    selection: null,
    view: DEFAULT_VIEW,
    onion: DEFAULT_ONION,
    preview: DEFAULT_PREVIEW,
    effects: DEFAULT_EFFECTS,
    hover: null,
    notice: null,
    dirty: false,
    revision: 0,
    ...patch,
  };
}

function setup(): { doc: FakeDoc; canvas: FakeCanvas; r: ReturnType<typeof rendererApi.create> } {
  const fdoc = new FakeDoc();
  const canvas = new FakeCanvas(fdoc, 'main');
  // 모듈 경계 밖 가짜 객체라 HTMLCanvasElement로 넘긴다(확인용 테스트에서만)
  const r = rendererApi.create(canvas as unknown as HTMLCanvasElement);
  return { doc: fdoc, canvas, r };
}

function hashes(doc: PixelDocument): string[] {
  return doc.layers.flatMap((l) => doc.frames.map((f) => bufferApi.hash(documentApi.getCel(doc, l.id, f.id))));
}

describe('render-canvas 가짜 컨텍스트 확인', () => {
  it('create는 imageRendering을 pixelated로 두고, syncSize(true) 뒤 render해도 drawImage 시점에 imageSmoothingEnabled가 false다', () => {
    const { canvas, r } = setup();
    expect(canvas.style.imageRendering).toBe('pixelated');
    // 400×300 CSS, dpr 2 → 800×600
    expect(r.syncSize()).toBe(true);
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    expect(canvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(r.syncSize()).toBe(false);
    // 창 크기 변경: 크기 대입이 컨텍스트를 기본값(true)으로 되돌린다
    canvas.clientWidth = 401;
    canvas.clientHeight = 299.6; // clientHeight는 정수지만 반올림 경로를 본다
    expect(r.syncSize()).toBe(true);
    expect(canvas.width).toBe(802);
    expect(canvas.height).toBe(599);
    canvas.ctx.calls = [];
    const doc = makeDoc(32, 32, 1);
    r.render(state(doc), { footprint: [] });
    const draws = canvas.ctx.calls.filter((c) => c.op === 'drawImage');
    expect(draws.length).toBeGreaterThan(0);
    for (const d of draws) expect(d.st.imageSmoothingEnabled).toBe(false);
    expect(canvas.ctx.imageSmoothingEnabled).toBe(false);
  });

  it('size 대입을 syncSize 밖에서 해도(브라우저 기본 상태로 리셋) 다음 render가 false로 되돌린다', () => {
    const { canvas, r } = setup();
    r.syncSize();
    canvas.width = 640; // 컨텍스트 리셋 → imageSmoothingEnabled true
    expect(canvas.ctx.imageSmoothingEnabled).toBe(true);
    canvas.ctx.calls = [];
    r.render(state(makeDoc(16, 16, 1)), { footprint: [] });
    for (const d of canvas.ctx.calls.filter((c) => c.op === 'drawImage')) expect(d.st.imageSmoothingEnabled).toBe(false);
  });

  it('zoom 8, 32×32: 현재 프레임은 (272,172)에 256×256 정수 배율로 drawImage하고 보조 캔버스는 32×32다', () => {
    const { canvas, doc: fdoc, r } = setup();
    r.syncSize();
    canvas.ctx.calls = [];
    const doc = makeDoc(32, 32, 1);
    documentApi.celAt(doc, 0, 0).data.set([10, 20, 30, 255], 0);
    r.render(state(doc), { footprint: [] });
    const draws = canvas.ctx.calls.filter((c) => c.op === 'drawImage');
    expect(draws).toHaveLength(1);
    const [src, x, y, w, h] = draws[0].args;
    expect([x, y, w, h]).toEqual([272, 172, 256, 256]);
    expect(src).toBe(fdoc.created[0]); // created[0]: 보조 캔버스(renderer.ts:217), created[1]: 체커 타일(renderer.ts:191)
    const aux = fdoc.created[0];
    expect([aux.width, aux.height]).toEqual([32, 32]);
    // 보조 캔버스에 올린 화소가 셀 값 그대로(되읽기 없이)
    const puts = aux.ctx.calls.filter((c) => c.op === 'putImageData');
    expect(puts).toHaveLength(1);
    const img = puts[0].args[0] as { data: Uint8ClampedArray };
    expect(Array.from(img.data.slice(0, 4))).toEqual([10, 20, 30, 255]);
    expect(draws[0].st.globalAlpha).toBe(1);
    expect([draws[0].st.tx, draws[0].st.ty]).toEqual([0, 0]);
  });

  it('그리기 순서: 바깥 배경 → 체커 → 어니언(먼 것부터, globalAlpha) → 현재 프레임 → 격자 → 대칭 축 → 선택 → 커서', () => {
    const { canvas, r } = setup();
    r.syncSize();
    const doc = makeDoc(32, 32, 5);
    canvas.ctx.calls = [];
    r.render(
      state(doc, {
        activeFrame: 2,
        onion: { enabled: true, before: 2, after: 1, opacity: 0.6 },
        toolOptions: { ...DEFAULT_TOOL_OPTIONS, symmetry: true },
        selection: { x: 1, y: 1, w: 3, h: 3 },
      }),
      { footprint: [{ x: 0, y: 0 }] },
    );
    const seq: string[] = [];
    for (const c of canvas.ctx.calls) {
      if (c.op === 'fillRect' && c.st.fillStyle === '#1b1b22') seq.push('outside');
      else if (c.op === 'fillRect' && typeof c.st.fillStyle === 'object') seq.push('checker');
      else if (c.op === 'drawImage') seq.push(`img@${c.st.globalAlpha}`);
      else if (c.op === 'fill' && String(c.st.fillStyle).startsWith('rgba(255, 255, 255, 0.16')) seq.push('grid');
      else if (c.op === 'fill' && String(c.st.fillStyle).startsWith('rgba(8, 248, 248')) seq.push('axis');
      else if (c.op === 'strokeRect') seq.push('sel');
      else if (c.op === 'fill') seq.push(`cursor@${c.st.globalAlpha}`);
    }
    // 어니언: 거리 2(0번, 0.3) → 거리 1(1번 0.6, 3번 0.6) → 현재(1)
    expect(seq).toEqual(['outside', 'checker', 'img@0.3', 'img@0.6', 'img@0.6', 'img@1', 'grid', 'axis', 'sel', 'sel', 'cursor@0.5']);
    // 체커는 문서 원점으로 옮긴 좌표계에서 칠한다
    const chk = canvas.ctx.calls.find((c) => c.op === 'fillRect' && typeof c.st.fillStyle === 'object');
    expect([chk?.st.tx, chk?.st.ty]).toEqual([272, 172]);
    expect(chk?.args).toEqual([0, 0, 256, 256]);
  });

  it('zoom 3 또는 showGrid false면 격자 색 fill이 없다', () => {
    for (const view of [
      { zoom: 3, panX: 0, panY: 0, showGrid: true },
      { zoom: 8, panX: 0, panY: 0, showGrid: false },
    ]) {
      const { canvas, r } = setup();
      r.syncSize();
      canvas.ctx.calls = [];
      r.render(state(makeDoc(32, 32, 1), { view }), { footprint: [] });
      const grid = canvas.ctx.calls.filter((c) => (c.op === 'fill' || c.op === 'rect') && String(c.st.fillStyle).includes('0.16'));
      expect(grid).toEqual([]);
    }
    // 대조: zoom 8 showGrid true면 31+31개 rect
    const { canvas, r } = setup();
    r.syncSize();
    canvas.ctx.calls = [];
    r.render(state(makeDoc(32, 32, 1)), { footprint: [] });
    const rects = canvas.ctx.calls.filter((c) => c.op === 'rect' && String(c.st.fillStyle).includes('0.16'));
    expect(rects).toHaveLength(62);
  });

  it('어니언 스킨을 켜고 render해도 모든 셀 해시가 같다', () => {
    const { r } = setup();
    r.syncSize();
    const doc = makeDoc(8, 8, 4);
    for (let f = 0; f < 4; f++) documentApi.celAt(doc, 0, f).data.set([200, 100, 50, 128, 1, 2, 3, 255], f * 8);
    const before = hashes(doc);
    for (let f = 0; f < 4; f++) {
      r.render(state(doc, { activeFrame: f, onion: { enabled: true, before: 3, after: 3, opacity: 1 } }), { footprint: [{ x: 1, y: 1 }] });
    }
    expect(hashes(doc)).toEqual(before);
  });

  it('어니언 캐시: 다른 프레임을 기록으로 고치면(revision 증가) 다시 계산하고, 같은 revision이면 이전 결과를 쓴다', () => {
    const { canvas, doc: fdoc, r } = setup();
    r.syncSize();
    const doc = makeDoc(4, 1, 2);
    const onion = { enabled: true, before: 1, after: 0, opacity: 0.5 };
    r.render(state(doc, { activeFrame: 1, onion, revision: 0 }), { footprint: [] });
    const aux = fdoc.created[0];
    const firstOnion = () => {
      const puts = aux.ctx.calls.filter((c) => c.op === 'putImageData');
      return Array.from((puts[puts.length - 2].args[0] as { data: Uint8ClampedArray }).data);
    };
    expect(firstOnion()).toEqual(new Array(16).fill(0));
    // 0번 프레임을 히스토리 기록으로 고친다
    const h = historyApi.create(doc);
    const tx = h.beginTransaction('펜');
    const cel = tx.cel(doc.layers[0].id, doc.frames[0].id);
    cel.data.set([9, 9, 9, 255], 0);
    tx.commit();
    aux.ctx.calls = [];
    r.render(state(doc, { activeFrame: 1, onion, revision: 1 }), { footprint: [] });
    // 이전 틴트 (240,64,64) + 원래 알파 255
    expect(firstOnion().slice(0, 4)).toEqual([240, 64, 64, 255]);
    void canvas;
  });
});

describe('render-canvas 어니언 캐시 경계(참고)', () => {
  it('획 도중 활성 프레임을 옮긴 뒤 획을 취소하면(revision 그대로) 어니언에 취소된 화소가 남는다', () => {
    const { doc: fdoc, r } = setup();
    r.syncSize();
    const doc = makeDoc(4, 1, 2);
    const onion = { enabled: true, before: 1, after: 0, opacity: 0.5 };
    const h = historyApi.create(doc);
    // 0번 프레임에서 획 시작(live), revision 0
    const tx = h.beginTransaction('펜');
    tx.cel(doc.layers[0].id, doc.frames[0].id).data.set([9, 9, 9, 255], 0);
    // 획 도중 다음 프레임으로 이동해 render: 어니언(0번)에 live 화소가 들어간다
    r.render(state(doc, { activeFrame: 1, onion, revision: 0 }), { footprint: [] });
    // 획 취소: 셀은 원래대로, revision 그대로
    tx.cancel();
    expect(Array.from(documentApi.celAt(doc, 0, 0).data.slice(0, 4))).toEqual([0, 0, 0, 0]);
    const aux = fdoc.created[0];
    aux.ctx.calls = [];
    r.render(state(doc, { activeFrame: 1, onion, revision: 0 }), { footprint: [] });
    const puts = aux.ctx.calls.filter((c) => c.op === 'putImageData');
    const onionData = Array.from((puts[0].args[0] as { data: Uint8ClampedArray }).data.slice(0, 4));
    // 셀은 투명인데 어니언 버퍼는 이전 틴트를 그대로 쓴다(캐시 재사용)
    expect(onionData).toEqual([240, 64, 64, 255]);
  });
});
