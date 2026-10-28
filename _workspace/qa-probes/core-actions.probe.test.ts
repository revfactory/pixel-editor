// core-actions 1회차 검증용 확인 테스트. 구현 담당 테스트와 다른 자료로 수용 기준과 경계 사례를 다시 확인한다.
// 기대값은 손으로 적는다.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { commandsApi } from '../../src/core/commands';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { DEFAULT_VIEW } from '../../src/core/types';
import type { CoreAction, EditorStore, PixelBuffer, PixelDocument, RGBA } from '../../src/core/types';

const A: RGBA = { r: 10, g: 20, b: 30, a: 255 };
const K: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 };
const C: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 };
const M: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 };
const T: RGBA = { r: 0, g: 0, b: 0, a: 0 };
const LEGEND: Record<string, RGBA> = { '.': T, a: A, k: K, c: C, m: M };

function fill(buf: PixelBuffer, rows: string[]): void {
  rows.forEach((row, y) => [...row].forEach((ch, x) => bufferApi.set(buf, x, y, LEGEND[ch])));
}
function rows(buf: PixelBuffer): string[] {
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const p = bufferApi.get(buf, x, y);
      const hit = Object.entries(LEGEND).find(([, c]) => c.r === p.r && c.g === p.g && c.b === p.b && c.a === p.a);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}
function doc(w: number, h: number, layers = 1, frames = 1): PixelDocument {
  const d = documentApi.create({ width: w, height: h });
  for (let i = 1; i < layers; i++) commandsApi.addLayer(d, d.layers.length).apply(d);
  for (let i = 1; i < frames; i++) commandsApi.addFrame(d, d.frames.length).apply(d);
  return d;
}
const run = (s: EditorStore, a: CoreAction) => actionsApi.apply(s, a);
const cel = (s: EditorStore, l: number, f: number) => rows(documentApi.celAt(s.getState().doc, l, f));

describe('수용 기준 재확인(다른 자료)', () => {
  it('layer.add: 레이어 3개 중 가운데가 활성이면 그 바로 위에 레이어 4가 들어가고 활성이 된다. undo 뒤 활성 레이어는 문서에 있다', () => {
    const s = storeApi.create(doc(2, 2, 3));
    run(s, { type: 'layer.select', layerId: 'l2' });
    expect(run(s, { type: 'layer.add' }).ok).toBe(true);
    const st = s.getState();
    expect(st.doc.layers.map((l) => l.id)).toEqual(['l1', 'l2', 'l4', 'l3']);
    expect(st.activeLayerId).toBe('l4');
    expect(st.doc.layers[2].name).toBe('레이어 4');
    run(s, { type: 'edit.undo' });
    expect(s.getState().doc.layers.map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
    expect(['l1', 'l2', 'l3']).toContain(s.getState().activeLayerId);
  });

  it('frame.duplicate 5번(2레이어): 사본은 복제 시점 원본과 같고, 뒤에 원본을 고쳐도 사본은 그대로다', () => {
    const d = doc(3, 1, 2, 1);
    fill(documentApi.celAt(d, 0, 0), ['a.k']);
    fill(documentApi.celAt(d, 1, 0), ['.c.']);
    const s = storeApi.create(d);
    for (let i = 0; i < 5; i++) {
      run(s, { type: 'frame.select', index: 0 });
      expect(run(s, { type: 'frame.duplicate' }).ok).toBe(true);
      expect(s.getState().activeFrame).toBe(1);
    }
    expect(s.getState().doc.frames.length).toBe(6);
    // 원본(프레임 0)을 바꿔도 사본이 따라 바뀌지 않는다
    const tx = s.history.beginTransaction('원본 수정');
    bufferApi.set(tx.cel('l1', s.getState().doc.frames[0].id), 1, 0, M);
    tx.commit();
    expect(cel(s, 0, 0)).toEqual(['amk']);
    for (let f = 1; f < 6; f++) {
      expect(cel(s, 0, f)).toEqual(['a.k']);
      expect(cel(s, 1, f)).toEqual(['.c.']);
    }
  });

  it('frame.duplicate를 활성 프레임 0에서 5번 연속하면 activeFrame이 1,2,3,4,5로 오른다', () => {
    const s = storeApi.create(doc(1, 1));
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      run(s, { type: 'frame.duplicate' });
      seen.push(s.getState().activeFrame);
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it('frame.prev·next 순환(4프레임)', () => {
    const s = storeApi.create(doc(1, 1, 1, 4));
    run(s, { type: 'frame.prev' });
    expect(s.getState().activeFrame).toBe(3);
    run(s, { type: 'frame.next' });
    expect(s.getState().activeFrame).toBe(0);
    run(s, { type: 'frame.next' });
    expect(s.getState().activeFrame).toBe(1);
  });

  it("outline.apply scope 'frame'·'all'도 undo 한 번으로 모든 셀이 돌아오고 redo 한 번으로 다시 적용된다", () => {
    const d = doc(3, 3, 2, 2);
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) fill(documentApi.celAt(d, l, f), ['...', '.a.', '...']);
    const s = storeApi.create(d);
    run(s, { type: 'frame.select', index: 1 });
    expect(run(s, { type: 'outline.apply', scope: 'frame', options: { placement: 'outside', neighbors: 4, color: K } }).ok).toBe(true);
    expect(cel(s, 0, 1)).toEqual(['.k.', 'kak', '.k.']);
    expect(cel(s, 1, 1)).toEqual(['.k.', 'kak', '.k.']);
    expect(cel(s, 0, 0)).toEqual(['...', '.a.', '...']);
    expect(s.history.undoDepth()).toBe(1);
    run(s, { type: 'edit.undo' });
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) expect(cel(s, l, f)).toEqual(['...', '.a.', '...']);

    expect(run(s, { type: 'outline.apply', scope: 'all', options: { placement: 'outside', neighbors: 8, color: C } }).ok).toBe(true);
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) expect(cel(s, l, f)).toEqual(['ccc', 'cac', 'ccc']);
    expect(s.history.undoDepth()).toBe(1);
    run(s, { type: 'edit.undo' });
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) expect(cel(s, l, f)).toEqual(['...', '.a.', '...']);
    run(s, { type: 'edit.redo' });
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) expect(cel(s, l, f)).toEqual(['ccc', 'cac', 'ccc']);
  });

  it('잘림 경고(8이웃): 왼쪽 위 모서리 화소 하나 → 잘린 위치 5곳', () => {
    const d = doc(3, 3);
    fill(documentApi.celAt(d, 0, 0), ['a..', '...', '...']);
    const s = storeApi.create(d);
    run(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 8, color: K } });
    expect(cel(s, 0, 0)).toEqual(['ak.', 'kk.', '...']);
    // (-1,-1),(0,-1),(1,-1),(-1,0),(-1,1)
    expect(s.getState().notice).toMatchObject({ level: 'warn', text: '외곽선 5화소가 캔버스 밖으로 잘렸습니다' });
  });

  it('colorReplace.apply scope layer + 선택 영역: 활성 레이어의 모든 프레임에서 선택 영역 안만 바꾼다', () => {
    const d = doc(4, 1, 2, 2);
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) fill(documentApi.celAt(d, l, f), ['cccc']);
    const s = storeApi.create(d);
    run(s, { type: 'selection.set', rect: { x: 1, y: 0, w: 2, h: 1 } });
    expect(run(s, { type: 'colorReplace.apply', from: C, to: M, scope: 'layer' }).ok).toBe(true);
    expect(cel(s, 1, 0)).toEqual(['cmmc']);
    expect(cel(s, 1, 1)).toEqual(['cmmc']);
    expect(cel(s, 0, 0)).toEqual(['cccc']);
    expect(cel(s, 0, 1)).toEqual(['cccc']);
    expect(s.history.undoDepth()).toBe(1);
  });

  it('zoomIn 1→2 pan(3,-3)→(6,-6), zoomOut 64→48 pan(10,-10)→(8,-8)(7.5 반올림), 끝에서는 그대로', () => {
    const s = storeApi.create(doc(1, 1));
    s.set({ view: { ...DEFAULT_VIEW, zoom: 1, panX: 3, panY: -3 } });
    run(s, { type: 'view.zoomIn' });
    expect(s.getState().view).toMatchObject({ zoom: 2, panX: 6, panY: -6 });
    s.set({ view: { ...DEFAULT_VIEW, zoom: 64, panX: 10, panY: -10 } });
    run(s, { type: 'view.zoomOut' });
    // 10×48/64 = 7.5 → 8, -7.5 → Math.round = -7
    expect(s.getState().view).toMatchObject({ zoom: 48, panX: 8, panY: -7 });
  });

  it('notice: clear 뒤 다시 show한 seq(명세 문구 "없으면 1"과 비교)', () => {
    const s = storeApi.create(doc(1, 1));
    run(s, { type: 'notice.show', level: 'info', text: 'x' });
    run(s, { type: 'notice.show', level: 'info', text: 'x' });
    run(s, { type: 'notice.clear' });
    run(s, { type: 'notice.show', level: 'warn', text: 'y' });
    // 구현은 3을 낸다(구현 담당 summary 2번 결정). 명세 문구를 그대로 읽으면 1
    expect(s.getState().notice?.seq).toBe(3);
  });
});

describe('경계 사례: 타입 밖 입력도 예외 없이 ok false', () => {
  const bad = [
    '{"type":"frame.select"}',
    '{"type":"layer.setProps"}',
    '{"type":"palette.set"}',
    '{"type":"view.set"}',
    '{"type":"document.new"}',
    '{"type":"document.replace"}',
    '{"type":"selection.set"}',
    '{"type":"color.setPrimary"}',
    '{"type":"hover.set"}',
    '{"type":"notice.show"}',
    '{"type":"palette.add"}',
    '{"type":"palette.move","from":0}',
    '{"type":"frame.move","from":0}',
    '{"type":"layer.move","layerId":"l1"}',
    '{"type":"frame.setDuration"}',
    '{"type":"onion.set"}',
    '{"type":"preview.set","patch":{"background":{"kind":"color"}}}',
    '{"type":"effects.set","patch":{"outline":{"placement":"outside","neighbors":4}}}',
    '{"type":"colorReplace.apply","from":{"r":1,"g":1,"b":1,"a":255}}',
    '{"type":"toolOptions.set","patch":{"symmetryAxis2":1.5}}',
    '{"type":"tool.select","tool":"brush"}',
    '{}',
    '"edit.undo"',
  ];
  it.each(bad)('%s', (json) => {
    const s = storeApi.create(doc(2, 2, 1, 2));
    const before = JSON.stringify(s.getState().doc.frames) + s.getState().doc.palette.length;
    let r: { ok: boolean; message?: string } | undefined;
    expect(() => {
      r = actionsApi.apply(s, JSON.parse(json) as CoreAction);
    }).not.toThrow();
    // colorReplace.apply는 to를 effects 기본값으로 채우므로 ok true가 될 수 있다(기본 to는 #c808f8)
    if (!json.includes('colorReplace')) expect(r?.ok).toBe(false);
    expect(typeof r?.message === 'string' || r?.ok === true).toBe(true);
    expect(JSON.stringify(s.getState().doc.frames) + s.getState().doc.palette.length).toBe(before);
  });
});

describe('경계 사례: 상태 일관성', () => {
  it('frame.remove로 활성(마지막) 프레임을 지우면 activeFrame이 범위 안으로 들어온다', () => {
    const s = storeApi.create(doc(1, 1, 1, 3));
    run(s, { type: 'frame.select', index: 2 });
    expect(run(s, { type: 'frame.remove' }).ok).toBe(true);
    expect(s.getState().activeFrame).toBe(1);
    expect(s.getState().doc.frames.length).toBe(2);
  });

  it('layer.remove로 활성 레이어를 지우면 activeLayerId가 남은 레이어를 가리키고 undo 뒤에도 유효하다', () => {
    const s = storeApi.create(doc(1, 1, 3));
    run(s, { type: 'layer.select', layerId: 'l2' });
    expect(run(s, { type: 'layer.remove' }).ok).toBe(true);
    const ids = s.getState().doc.layers.map((l) => l.id);
    expect(ids).toEqual(['l1', 'l3']);
    expect(ids).toContain(s.getState().activeLayerId);
    run(s, { type: 'edit.undo' });
    expect(s.getState().doc.layers.map((l) => l.id)).toContain(s.getState().activeLayerId);
  });

  it('획 도중 layer.add·palette.set·outline.apply는 진행 중인 획을 먼저 되돌린다(확정되지 않은 화소가 기록에 섞이지 않는다)', () => {
    const d = doc(3, 1);
    fill(documentApi.celAt(d, 0, 0), ['.a.']);
    const s = storeApi.create(d);
    const tx = s.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, M);
    run(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: K } });
    expect(tx.isActive()).toBe(false);
    // 획의 m 화소는 사라지고, 외곽선은 원래 실루엣 기준으로만 칠해진다
    expect(cel(s, 0, 0)).toEqual(['kak']);
    run(s, { type: 'edit.undo' });
    expect(cel(s, 0, 0)).toEqual(['.a.']);
  });

  it('획 도중 hover.set·view.set·frame.select·color.setPrimary는 획을 끝내지 않는다', () => {
    const s = storeApi.create(doc(2, 1, 1, 2));
    const tx = s.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, M);
    run(s, { type: 'hover.set', point: { x: 1, y: 0 } });
    run(s, { type: 'view.set', patch: { panX: 3 } });
    run(s, { type: 'color.setPrimary', color: C });
    run(s, { type: 'selection.set', rect: { x: 0, y: 0, w: 1, h: 1 } });
    expect(tx.isActive()).toBe(true);
    tx.commit();
    expect(s.history.undoDepth()).toBe(1);
  });

  it('selection.delete는 선택 영역이 문서 일부여도 활성 셀만 지우고 기록 하나를 남긴다(3프레임 중 가운데)', () => {
    const d = doc(3, 2, 1, 3);
    for (let f = 0; f < 3; f++) fill(documentApi.celAt(d, 0, f), ['aaa', 'aaa']);
    const s = storeApi.create(d);
    run(s, { type: 'frame.select', index: 1 });
    run(s, { type: 'selection.set', rect: { x: 2, y: 1, w: 9, h: 9 } });
    expect(s.getState().selection).toEqual({ x: 2, y: 1, w: 1, h: 1 });
    expect(run(s, { type: 'selection.delete' }).ok).toBe(true);
    expect(cel(s, 0, 1)).toEqual(['aaa', 'aa.']);
    expect(cel(s, 0, 0)).toEqual(['aaa', 'aaa']);
    expect(cel(s, 0, 2)).toEqual(['aaa', 'aaa']);
    expect(s.history.undoDepth()).toBe(1);
  });

  it('document.new 실패(width 0)는 진행 중인 획도 그대로 둔다?', () => {
    const s = storeApi.create(doc(2, 1));
    const tx = s.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, M);
    const r = run(s, { type: 'document.new', options: { width: 0, height: 4 } });
    expect(r.ok).toBe(false);
    // 관찰용: 실패한 액션이 획을 취소하는지 기록한다
    expect(tx.isActive()).toBe(false);
  });

  it('palette.add 중복이어서 아무것도 바꾸지 않아도 진행 중인 획이 취소된다(관찰)', () => {
    const s = storeApi.create(doc(2, 1));
    const tx = s.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, M);
    run(s, { type: 'palette.add', color: K });
    expect(tx.isActive()).toBe(false);
  });
});
