import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
} from '../core/types';
import type { EditorState, OnionSkinSettings, PixelBuffer, PixelDocument, Point, RGBA } from '../core/types';
import { onionApi } from './onion';
import { deviceCanvasSize, planRender, syncCanvasSize } from './renderer';
import type { DeviceRect } from './renderer';
import type { CanvasMetrics, OnionLayer, ViewLayout } from './types';
import { viewportApi } from './viewport';

// 기대값은 손으로 계산한 격자·숫자를 적는다(구현과 같은 식으로 다시 계산하지 않는다).
// 틴트 색: 이전 프레임 (240,64,64), 다음 프레임 (64,128,240). 계약 ONION_TINT_BEFORE·AFTER 값을 손으로 옮겨 적었다.

type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  '#': { r: 8, g: 8, b: 8, a: 255 },
  c: { r: 8, g: 248, b: 248, a: 255 },
  // 반투명 빨강(알파 128)
  h: { r: 255, g: 0, b: 0, a: 128 },
  // RGB는 있지만 알파가 0인 화소. 합성·틴트 뒤에는 완전 투명이어야 한다
  z: { r: 255, g: 0, b: 0, a: 0 },
  // 이전 프레임 틴트: 불투명, 알파 128
  R: { r: 240, g: 64, b: 64, a: 255 },
  r: { r: 240, g: 64, b: 64, a: 128 },
  // 다음 프레임 틴트: 불투명, 알파 128
  B: { r: 64, g: 128, b: 240, a: 255 },
  b: { r: 64, g: 128, b: 240, a: 128 },
};

function paint(cel: PixelBuffer, rows: readonly string[]): void {
  if (rows.length !== cel.height) throw new Error(`행 수 ${rows.length}가 셀 높이 ${cel.height}와 다르다`);
  rows.forEach((row, y) => {
    if (row.length !== cel.width) throw new Error(`행 ${y}의 길이가 ${cel.width}가 아니다`);
    for (let x = 0; x < cel.width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      const i = (y * cel.width + x) * 4;
      cel.data[i] = c.r;
      cel.data[i + 1] = c.g;
      cel.data[i + 2] = c.b;
      cel.data[i + 3] = c.a;
    }
  });
}

/** 범례 색과 RGBA가 정확히 같은 문자로 바꾼다. 'z'는 '.'과 구분하려고 제외한다. 범례에 없는 색은 '?' */
function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND).filter(([k]) => k !== 'z');
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

/** 프레임 frames개, 레이어 layers개인 투명 문서. 프레임 id는 f1, f2, … 순서다 */
function makeDoc(width: number, height: number, frames: number, layers = 1): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let f = 2; f <= frames; f++) {
    const id = `f${f}`;
    doc.frames.push({ id, duration: 100 });
    for (const layer of doc.layers) layer.cels.set(id, bufferApi.create(width, height));
  }
  for (let l = 2; l <= layers; l++) doc.layers.push(documentApi.makeLayer(doc, `레이어 ${l}`));
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

/** 5×1 문서의 프레임 k에 (k, 0) 화소 하나를 칠해 어니언 결과가 어느 프레임에서 왔는지 알아볼 수 있게 한다 */
function markedFiveFrames(): PixelDocument {
  const doc = makeDoc(5, 1, 5);
  for (let k = 0; k < 5; k++) {
    paint(documentApi.celAt(doc, 0, k), ['.....'.slice(0, k) + '#' + '.....'.slice(k + 1)]);
  }
  return doc;
}

function onion(patch: Partial<OnionSkinSettings>): OnionSkinSettings {
  return { enabled: true, before: 1, after: 1, opacity: 0.35, ...patch };
}

function summary(layers: readonly OnionLayer[]): { frameIndex: number; side: string; rows: string[] }[] {
  return layers.map((l) => ({ frameIndex: l.frameIndex, side: l.side, rows: toRows(l.buffer) }));
}

/** 모든 셀의 해시. 어니언 스킨이 셀을 바꾸지 않는지 비교하는 데 쓴다 */
function celHashes(doc: PixelDocument): string[] {
  const out: string[] = [];
  for (const layer of doc.layers) {
    for (const frame of doc.frames) out.push(`${layer.id}/${frame.id}:${bufferApi.hash(documentApi.getCel(doc, layer.id, frame.id))}`);
  }
  return out;
}

describe('onionApi.build', () => {
  it('5프레임 문서의 2번 프레임에서 before 1·after 1로 build하면 1번(before)과 3번(after) 두 개를 돌려주고, 0번 프레임에서는 after 하나만 돌려준다', () => {
    const doc = markedFiveFrames();
    expect(summary(onionApi.build(doc, 2, onion({ before: 1, after: 1 })))).toEqual([
      { frameIndex: 1, side: 'before', rows: ['.R...'] },
      { frameIndex: 3, side: 'after', rows: ['...B.'] },
    ]);
    expect(summary(onionApi.build(doc, 0, onion({ before: 1, after: 1 })))).toEqual([
      { frameIndex: 1, side: 'after', rows: ['.B...'] },
    ]);
  });

  it('마지막 프레임에서는 before만 돌려주고 처음·끝을 넘어 돌지 않는다', () => {
    const doc = markedFiveFrames();
    expect(summary(onionApi.build(doc, 4, onion({ before: 1, after: 3 })))).toEqual([
      { frameIndex: 3, side: 'before', rows: ['...R.'] },
    ]);
    // 1번 프레임에서 before 3: 0번만 있고 -1, -2번(끝으로 넘어간 4, 3번)은 없다
    expect(summary(onionApi.build(doc, 1, onion({ before: 3, after: 0 })))).toEqual([
      { frameIndex: 0, side: 'before', rows: ['R....'] },
    ]);
  });

  it('before 2이면 거리 1의 opacity는 settings.opacity, 거리 2는 settings.opacity/2이고 목록에서 거리 2가 먼저 나온다', () => {
    const doc = markedFiveFrames();
    const layers = onionApi.build(doc, 2, onion({ before: 2, after: 0, opacity: 0.4 }));
    expect(layers.map((l) => [l.frameIndex, l.side])).toEqual([
      [0, 'before'],
      [1, 'before'],
    ]);
    expect(layers[0].opacity).toBeCloseTo(0.2, 12);
    expect(layers[1].opacity).toBe(0.4);
  });

  it('before 3·after 3이면 앞뒤 모두 먼 프레임부터 나오고 거리 k의 opacity는 settings.opacity/k다', () => {
    const doc = markedFiveFrames();
    const layers = onionApi.build(doc, 2, onion({ before: 3, after: 3, opacity: 0.6 }));
    // 거리 3은 -1·5번이라 없다. 거리 2(0번·4번) → 거리 1(1번·3번)
    expect(layers.map((l) => [l.frameIndex, l.side])).toEqual([
      [0, 'before'],
      [4, 'after'],
      [1, 'before'],
      [3, 'after'],
    ]);
    const expected = [0.3, 0.3, 0.6, 0.6];
    layers.forEach((l, i) => expect(l.opacity).toBeCloseTo(expected[i], 12));
  });

  it('틴트 버퍼의 불투명 화소는 틴트 색 RGB와 원래 알파를 갖고 투명 화소는 투명이다', () => {
    // 4×2, 프레임 2개, 레이어 3개(l1 아래, l2 opacity 0.5, l3 숨김)
    const doc = makeDoc(4, 2, 2, 3);
    doc.layers[1].opacity = 0.5;
    doc.layers[2].visible = false;
    paint(documentApi.celAt(doc, 0, 0), ['...h', '....']);
    paint(documentApi.celAt(doc, 0, 1), ['#ch.', 'z...']);
    paint(documentApi.celAt(doc, 1, 1), ['....', '.#..']);
    paint(documentApi.celAt(doc, 2, 1), ['....', '...#']);

    // 0번 프레임에서 본 1번 프레임(after):
    // (0,0) 검정·(1,0) 시안은 알파 255 → B, (2,0) 알파 128 → b, (0,1)은 알파 0이라 RGB가 있어도 투명,
    // (1,1)은 opacity 0.5 레이어의 불투명 화소: 255×0.5 = 127.5 → Math.round → 128 → b, (3,1)은 숨긴 레이어라 투명
    expect(summary(onionApi.build(doc, 0, onion({ before: 1, after: 1 })))).toEqual([
      { frameIndex: 1, side: 'after', rows: ['BBb.', '.b..'] },
    ]);
    // 1번 프레임에서 본 0번 프레임(before): 알파 128 화소가 이전 틴트 + 알파 128
    expect(summary(onionApi.build(doc, 1, onion({ before: 1, after: 1 })))).toEqual([
      { frameIndex: 0, side: 'before', rows: ['...r', '....'] },
    ]);
  });

  it('1×1 문서에서도 불투명 화소 하나를 틴트한다', () => {
    const doc = makeDoc(1, 1, 2);
    paint(documentApi.celAt(doc, 0, 0), ['c']);
    expect(summary(onionApi.build(doc, 1, onion({})))).toEqual([{ frameIndex: 0, side: 'before', rows: ['R'] }]);
  });

  it('프레임이 하나뿐인 문서는 켜져 있어도 []다', () => {
    const doc = makeDoc(3, 3, 1);
    paint(documentApi.celAt(doc, 0, 0), ['###', '###', '###']);
    expect(onionApi.build(doc, 0, onion({ before: 3, after: 3 }))).toEqual([]);
  });

  it('settings.enabled가 false면 []이고, build 전후 모든 셀 data가 같다', () => {
    const doc = makeDoc(4, 2, 3, 2);
    doc.layers[1].opacity = 0.5;
    paint(documentApi.celAt(doc, 0, 0), ['#ch.', 'z...']);
    paint(documentApi.celAt(doc, 1, 0), ['.#..', 'h...']);
    paint(documentApi.celAt(doc, 0, 1), ['c...', '...#']);
    paint(documentApi.celAt(doc, 1, 2), ['h..c', '....']);
    const hashes = celHashes(doc);
    const copies = doc.layers.map((l) => doc.frames.map((f) => bufferApi.clone(documentApi.getCel(doc, l.id, f.id))));

    expect(onionApi.build(doc, 1, { enabled: false, before: 3, after: 3, opacity: 1 })).toEqual([]);
    // 켠 상태로 build해도 셀은 그대로다(어니언 스킨은 셀 데이터에 들어가지 않는다)
    expect(onionApi.build(doc, 1, onion({ before: 3, after: 3, opacity: 1 }))).toHaveLength(2);

    expect(celHashes(doc)).toEqual(hashes);
    doc.layers.forEach((l, li) =>
      doc.frames.forEach((f, fi) => expect(bufferApi.equals(documentApi.getCel(doc, l.id, f.id), copies[li][fi])).toBe(true)),
    );
  });

  it('범위 밖 프레임 인덱스는 Error를 던진다', () => {
    const doc = makeDoc(2, 2, 3);
    expect(() => onionApi.build(doc, 3, onion({}))).toThrow(Error);
    expect(() => onionApi.build(doc, -1, onion({}))).toThrow(Error);
  });
});

// ─────────────────────────────────────────────────────────────
// 렌더러 그리기 계획(planRender). 캔버스 없이 계산할 수 있는 부분을 검사한다.
// 실제 캔버스 설정(image-rendering, imageSmoothingEnabled)은 브라우저 검증에서 확인한다.
// ─────────────────────────────────────────────────────────────

/** css 400×300, device 800×600(비율 2) */
const M: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };

function editorState(doc: PixelDocument, patch: Partial<EditorState> = {}): EditorState {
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

function plan(state: EditorState, layout: ViewLayout, footprint: readonly Point[] = [], cw = 800, ch = 600) {
  return planRender(state, { footprint }, layout, cw, ch);
}

function sortRects(rects: readonly DeviceRect[]): DeviceRect[] {
  return [...rects].sort((a, b) => a.x - b.x || a.y - b.y || a.w - b.w || a.h - b.h);
}

const L8: ViewLayout = { zoom: 8, originX: 272, originY: 172 };

describe('planRender', () => {
  it('(브라우저) zoom 8, 문서 32×32에서 문서 화소 (0,0)은 장치 좌표 (originX, originY)부터 8×8 칸으로 그려진다', () => {
    const doc = makeDoc(32, 32, 1);
    const state = editorState(doc, { view: { zoom: 8, panX: 0, panY: 0, showGrid: true } });
    // (800 - 256)/2 = 272, (600 - 256)/2 = 172
    const layout = viewportApi.layout(state.view, 32, 32, M);
    expect(layout).toEqual(L8);
    const p = plan(state, layout, [{ x: 0, y: 0 }]);
    // 문서 전체는 정수 배율 32×8 = 256 장치 화소
    expect(p.doc).toEqual({ x: 272, y: 172, w: 256, h: 256 });
    expect(p.visibleDoc).toEqual({ x: 272, y: 172, w: 256, h: 256 });
    expect(p.cursor).toEqual({ mode: 'fill', rects: [{ x: 272, y: 172, w: 8, h: 8 }] });
    // 화소 (31,31)은 272 + 31×8 = 520, 172 + 248 = 420부터 8×8
    expect(plan(state, layout, [{ x: 31, y: 31 }]).cursor.rects).toEqual([{ x: 520, y: 420, w: 8, h: 8 }]);
  });

  it('(브라우저) zoom 3이거나 showGrid가 false면 격자선이 없다', () => {
    const doc = makeDoc(32, 32, 1);
    const z3 = editorState(doc, { view: { zoom: 3, panX: 0, panY: 0, showGrid: true } });
    expect(plan(z3, viewportApi.layout(z3.view, 32, 32, M)).gridLines).toEqual([]);
    const off = editorState(doc, { view: { zoom: 8, panX: 0, panY: 0, showGrid: false } });
    expect(plan(off, viewportApi.layout(off.view, 32, 32, M)).gridLines).toEqual([]);
  });

  it('zoom 4(GRID_MIN_ZOOM)부터 화소 경계마다 1 장치 화소 격자선을 그린다', () => {
    // 문서 4×3, zoom 4, 캔버스 40×30: originX = (40-16)/2 = 12, originY = (30-12)/2 = 9
    const doc = makeDoc(4, 3, 1);
    const state = editorState(doc, { view: { zoom: 4, panX: 0, panY: 0, showGrid: true } });
    const layout = viewportApi.layout(state.view, 4, 3, { ...M, cssWidth: 40, cssHeight: 30, deviceWidth: 40, deviceHeight: 30 });
    expect(layout).toEqual({ zoom: 4, originX: 12, originY: 9 });
    expect(plan(state, layout, [], 40, 30).gridLines).toEqual([
      // 세로선: 화소 경계 x = 12 + 4, 8, 12
      { x: 16, y: 9, w: 1, h: 12 },
      { x: 20, y: 9, w: 1, h: 12 },
      { x: 24, y: 9, w: 1, h: 12 },
      // 가로선: y = 9 + 4, 8
      { x: 12, y: 13, w: 16, h: 1 },
      { x: 12, y: 17, w: 16, h: 1 },
    ]);
  });

  it('zoom 8, 문서 32×32의 격자선은 세로 31개(x 280~520)와 가로 31개(y 180~420)다', () => {
    const doc = makeDoc(32, 32, 1);
    const state = editorState(doc);
    const lines = plan(state, L8).gridLines;
    const vertical = lines.filter((r) => r.w === 1);
    const horizontal = lines.filter((r) => r.h === 1);
    expect(vertical).toHaveLength(31);
    expect(horizontal).toHaveLength(31);
    expect(vertical[0]).toEqual({ x: 280, y: 172, w: 1, h: 256 });
    expect(vertical[30]).toEqual({ x: 520, y: 172, w: 1, h: 256 });
    expect(horizontal[0]).toEqual({ x: 272, y: 180, w: 256, h: 1 });
    expect(horizontal[30]).toEqual({ x: 272, y: 420, w: 256, h: 1 });
  });

  it('문서가 캔버스보다 크면 보이는 부분의 격자선만 만든다', () => {
    // 문서 32×32, zoom 8, origin (-78, -78), 캔버스 100×100: 보이는 경계 x = -78 + 8i 중 0~99 → i 10~22
    const doc = makeDoc(32, 32, 1);
    const p = plan(editorState(doc), { zoom: 8, originX: -78, originY: -78 }, [], 100, 100);
    expect(p.visibleDoc).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(p.gridLines.filter((r) => r.w === 1).map((r) => r.x)).toEqual([2, 10, 18, 26, 34, 42, 50, 58, 66, 74, 82, 90, 98]);
    expect(p.gridLines.filter((r) => r.w === 1).every((r) => r.y === 0 && r.h === 100)).toBe(true);
  });

  it('1×1 문서와 캔버스 밖 문서에는 격자선이 없다', () => {
    const one = makeDoc(1, 1, 1);
    const s1 = editorState(one, { view: { zoom: 64, panX: 0, panY: 0, showGrid: true } });
    expect(plan(s1, viewportApi.layout(s1.view, 1, 1, M)).gridLines).toEqual([]);
    const doc = makeDoc(32, 32, 1);
    const p = plan(editorState(doc), { zoom: 8, originX: 900, originY: 0 });
    expect(p.visibleDoc).toBeNull();
    expect(p.gridLines).toEqual([]);
  });

  it('대칭 축은 axis2/2 화소 위치의 세로선이고 대칭이 꺼져 있으면 없다', () => {
    const doc = makeDoc(32, 32, 1);
    // axis2 기본값 31: 화소 15와 16의 경계 = 272 + 16×8 = 400. 폭 2로 399~400
    const on = editorState(doc, { toolOptions: { ...DEFAULT_TOOL_OPTIONS, symmetry: true } });
    expect(plan(on, L8).symmetryAxis).toEqual({ x: 399, y: 172, w: 2, h: 256 });
    // axis2 9: 화소 4(304~311)와 5(312~319)의 경계 312
    const custom = editorState(doc, { toolOptions: { ...DEFAULT_TOOL_OPTIONS, symmetry: true, symmetryAxis2: 9 } });
    expect(plan(custom, L8).symmetryAxis).toEqual({ x: 311, y: 172, w: 2, h: 256 });
    expect(plan(editorState(doc), L8).symmetryAxis).toBeNull();
  });

  it('홀수 너비 문서의 대칭 축은 가운데 화소의 한가운데를 지난다', () => {
    // 31×31, zoom 8, origin (276, 176): axis2 30, 가운데 화소 15는 396~403, 한가운데 400 → 399~400
    const doc = makeDoc(31, 31, 1);
    const state = editorState(doc, { toolOptions: { ...DEFAULT_TOOL_OPTIONS, symmetry: true } });
    expect(plan(state, { zoom: 8, originX: 276, originY: 176 }).symmetryAxis).toEqual({ x: 399, y: 176, w: 2, h: 248 });
  });

  it('선택 영역은 문서 화소 사각형을 장치 좌표로 옮긴 사각형이다', () => {
    const doc = makeDoc(32, 32, 1);
    // (2,3) 4×5 → (272+16, 172+24) 32×40
    expect(plan(editorState(doc, { selection: { x: 2, y: 3, w: 4, h: 5 } }), L8).selection).toEqual({ x: 288, y: 196, w: 32, h: 40 });
    expect(plan(editorState(doc), L8).selection).toBeNull();
  });

  it('커서 미리보기: 지우개는 2×2 화소 묶음의 바깥 테두리만 그린다', () => {
    const doc = makeDoc(32, 32, 1);
    const state = editorState(doc, { tool: 'eraser' });
    const p = plan(state, L8, [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
    ]);
    expect(p.cursor.mode).toBe('border');
    // 칸 (0,0)은 272~279, (1,0)은 280~287. 안쪽 경계(x 279/280, y 179/180)에는 선이 없다
    expect(sortRects(p.cursor.rects)).toEqual(
      sortRects([
        { x: 272, y: 172, w: 8, h: 1 },
        { x: 280, y: 172, w: 8, h: 1 },
        { x: 272, y: 187, w: 8, h: 1 },
        { x: 280, y: 187, w: 8, h: 1 },
        { x: 272, y: 172, w: 1, h: 8 },
        { x: 272, y: 180, w: 1, h: 8 },
        { x: 287, y: 172, w: 1, h: 8 },
        { x: 287, y: 180, w: 1, h: 8 },
      ]),
    );
  });

  it('커서 미리보기: 문서 밖 점은 빼고 겹친 점은 한 번만 칠한다', () => {
    const doc = makeDoc(32, 32, 1);
    const p = plan(editorState(doc), L8, [
      { x: -1, y: 0 },
      { x: 32, y: 5 },
      { x: 3, y: 2 },
      { x: 3, y: 2 },
      { x: 0, y: 32 },
    ]);
    expect(p.cursor).toEqual({ mode: 'fill', rects: [{ x: 296, y: 188, w: 8, h: 8 }] });
    expect(plan(editorState(doc), L8, []).cursor.rects).toEqual([]);
  });

  it('커서 미리보기: 주 색이 완전 투명이면 칠해 보일 색이 없어 테두리로 그린다', () => {
    const doc = makeDoc(32, 32, 1);
    const p = plan(editorState(doc, { primary: { r: 0, g: 0, b: 0, a: 0 } }), L8, [{ x: 0, y: 0 }]);
    expect(p.cursor.mode).toBe('border');
    expect(p.cursor.rects).toHaveLength(4);
  });

  it('(브라우저) 어니언 스킨을 켜고 그리기 계획과 어니언 버퍼를 만들어도 셀 해시가 바뀌지 않는다', () => {
    const doc = makeDoc(4, 2, 3, 2);
    paint(documentApi.celAt(doc, 0, 0), ['#ch.', '....']);
    paint(documentApi.celAt(doc, 1, 2), ['h..c', '..#.']);
    const before = celHashes(doc);
    const state = editorState(doc, { activeFrame: 1, onion: { enabled: true, before: 3, after: 3, opacity: 0.5 } });
    onionApi.build(doc, state.activeFrame, state.onion);
    plan(state, { zoom: 8, originX: 0, originY: 0 }, [{ x: 1, y: 1 }]);
    expect(celHashes(doc)).toEqual(before);
  });
});

// ─────────────────────────────────────────────────────────────
// 캔버스 버퍼 크기(통합 검증 N1). 기대값은 headless Chrome(--force-device-scale-factor)에서
// ResizeObserver device-pixel-content-box로 잰, 브라우저가 실제로 캔버스를 그리는 장치 화소 수다.
// ─────────────────────────────────────────────────────────────

/** 가짜 캔버스. clientWidth·clientHeight는 브라우저처럼 CSS 크기를 정수로 반올림한 값을 넣어 둔다 */
function fakeCanvas(width: number, height: number, rect: { left: number; top: number; right: number; bottom: number }) {
  return {
    width,
    height,
    clientWidth: Math.round(rect.right - rect.left),
    clientHeight: Math.round(rect.bottom - rect.top),
    getBoundingClientRect: () => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top }),
  };
}

describe('syncCanvasSize (통합 검증 N1: 정수가 아닌 devicePixelRatio에서 화면 확대 정수 배율)', () => {
  it('배율 1.25, CSS 높이 553.8(clientHeight 554)이면 버퍼 높이를 693이 아니라 692로 맞춰 줌 16의 문서 한 행이 16 장치 화소가 된다', () => {
    // 실제 편집 캔버스: 1280×800 창, 배율 1.25에서 잰 getBoundingClientRect 값 그대로
    const c = fakeCanvas(1100, 693, { left: 120, top: 38.79999923706055, right: 1000, bottom: 592.5999870300293 });
    expect(c.clientHeight).toBe(554);
    expect(syncCanvasSize(c, 1.25)).toBe(true);
    expect([c.width, c.height]).toEqual([1100, 692]);
    // 같은 크기로 다시 부르면 바꾸지 않고 false
    expect(syncCanvasSize(c, 1.25)).toBe(false);
    expect([c.width, c.height]).toEqual([1100, 692]);
  });

  it('배율 1.5·1.75·2의 실제 편집 캔버스 위치에서 브라우저가 그리는 장치 화소 크기와 같다', () => {
    const cases = [
      { dpr: 1.5, rect: { left: 120, top: 38.66666793823242, right: 1000, bottom: 592.8750419616699 }, want: [1320, 831] },
      {
        dpr: 1.75,
        rect: { left: 120.00000762939453, top: 38.57143020629883, right: 1000.0000686645508, bottom: 593.0625190734863 },
        want: [1540, 970],
      },
      { dpr: 2, rect: { left: 120, top: 39, right: 1000, bottom: 591.2109375 }, want: [1760, 1104] },
    ];
    for (const { dpr, rect, want } of cases) {
      const c = fakeCanvas(300, 150, rect);
      expect(syncCanvasSize(c, dpr)).toBe(true);
      expect([c.width, c.height]).toEqual(want);
    }
  });

  it('CSS 높이가 거의 같아도 위치에 따라 장치 화소 수가 다르다(가장자리마다 반올림): 배율 1.25에서 627·627·631행', () => {
    // 높이 × 1.25를 통째로 반올림하면 626·628·632가 되어 브라우저와 1 장치 화소 어긋난다
    expect(deviceCanvasSize({ left: 0, top: 11.475000381469727, right: 100, bottom: 512.6249942779541 }, 1.25)).toEqual({
      width: 125,
      height: 627,
    });
    expect(deviceCanvasSize({ left: 0, top: 12.58750057220459, right: 100, bottom: 514.612494468689 }, 1.25)).toEqual({
      width: 125,
      height: 627,
    });
    expect(deviceCanvasSize({ left: 0, top: 16.649999618530273, right: 100, bottom: 521.8624935150146 }, 1.25)).toEqual({
      width: 125,
      height: 631,
    });
  });

  it('정수 배율·정수 CSS 크기는 곱한 값 그대로이고, 1×1 캔버스와 크기 0(display:none) 캔버스도 처리한다', () => {
    expect(deviceCanvasSize({ left: 0, top: 0, right: 880, bottom: 554 }, 1)).toEqual({ width: 880, height: 554 });
    expect(deviceCanvasSize({ left: 120, top: 39, right: 1000, bottom: 593 }, 2)).toEqual({ width: 1760, height: 1108 });
    expect(deviceCanvasSize({ left: 0, top: 0, right: 1, bottom: 1 }, 1.25)).toEqual({ width: 1, height: 1 });
    const hidden = fakeCanvas(300, 150, { left: 0, top: 0, right: 0, bottom: 0 });
    expect(syncCanvasSize(hidden, 1.5)).toBe(true);
    expect([hidden.width, hidden.height]).toEqual([0, 0]);
  });

  it('devicePixelRatio가 0·음수·NaN이면 1로 본다', () => {
    const rect = { left: 10, top: 20, right: 330, bottom: 260 };
    for (const dpr of [0, -2, Number.NaN]) expect(deviceCanvasSize(rect, dpr)).toEqual({ width: 320, height: 240 });
  });
});

describe('renderer.ts 파일 검사', () => {
  const source = readFileSync(new URL('./renderer.ts', import.meta.url), 'utf8');
  // 블록 주석과 줄 주석을 지운 코드. renderer.ts에는 '//'가 들어간 문자열이 없다
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it("renderer.ts의 코드(주석 제외)에 getComputedStyle 호출과 'var(--' 문자열이 없고, 바깥 배경·체커보드 색은 CANVAS_COLORS에서 가져온다(파일 검색으로 확인)", () => {
    expect(code).not.toMatch(/getComputedStyle/);
    expect(code).not.toContain('var(--');
    expect(code).toContain('CANVAS_COLORS.outside');
    expect(code).toContain('CANVAS_COLORS.checkerA');
    expect(code).toContain('CANVAS_COLORS.checkerB');
    expect(code).toContain('CHECKER_CELL_PX');
    // 계약 값을 손으로 옮겨 적지 않았는지: 바깥 배경·체커보드 hex 값이 코드에 없다
    for (const hex of ['#1b1b22', '#3a3a46', '#2e2e38']) expect(code.toLowerCase()).not.toContain(hex);
  });

  it('render마다 imageSmoothingEnabled = false를 지정하고 create에서 imageRendering을 pixelated로 둔다', () => {
    const renderBody = code.slice(code.indexOf('function render('));
    expect(renderBody).toMatch(/ctx\.imageSmoothingEnabled = false/);
    expect(code).toMatch(/canvas\.style\.imageRendering = 'pixelated'/);
    // 문서 화소는 정수 배율 drawImage로만 확대한다. 캔버스에서 되읽은 값을 쓰지 않는다
    expect(code).not.toMatch(/getImageData/);
  });

  it('syncSize는 정수로 반올림된 clientWidth·clientHeight를 쓰지 않고 syncCanvasSize(getBoundingClientRect 가장자리 × dpr)로 버퍼 크기를 정한다', () => {
    expect(code).not.toMatch(/clientWidth|clientHeight/);
    const syncBody = code.slice(code.indexOf('function syncSize('), code.indexOf('function metrics('));
    expect(syncBody).toMatch(/syncCanvasSize\(canvas, /);
    expect(syncBody).toMatch(/ctx\.imageSmoothingEnabled = false/);
  });
});
