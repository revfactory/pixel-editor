import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../../../../src/core/buffer';
import { commandsApi } from '../../../../../src/core/commands';
import { documentApi } from '../../../../../src/core/document';
import { storeApi } from './store';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
} from '../../../../../src/core/types';
import type { Command, EditorStore, PixelBuffer, PixelDocument, RGBA, StoreChange, ToolId } from '../../../../../src/core/types';

// ASCII 격자 도우미(셀 확인용). 기대 격자는 손으로 적는다
const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  K: { r: 0x08, g: 0x08, b: 0x08, a: 255 },
  C: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
};

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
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

const layerIdsOf = (doc: PixelDocument): string[] => doc.layers.map((l) => l.id);

function nonNull(cmd: Command | null): Command {
  if (cmd === null) throw new Error('명령이 null이다');
  return cmd;
}

/** 받은 알림을 모두 기록하는 구독자 */
function record(store: EditorStore): { readonly changes: StoreChange[]; readonly stop: () => void } {
  const changes: StoreChange[] = [];
  const stop = store.subscribe((c) => {
    changes.push(c);
  });
  return { changes, stop };
}

/** 레이어 n개(l1~ln), 프레임 m개(f1~fm)인 w×h 문서. 명령으로 늘려 실제 구현과 같은 경로로 만든다 */
function docWith(layers: number, frames: number, width = 8, height = 8): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let i = 1; i < layers; i++) commandsApi.addLayer(doc, doc.layers.length).apply(doc);
  for (let i = 1; i < frames; i++) commandsApi.addFrame(doc, doc.frames.length).apply(doc);
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

describe('초기 상태', () => {
  it("storeApi.create(32×32 문서)의 초기 상태는 tool 'pen', activeLayerId 'l1', activeFrame 0, dirty false, revision 0이다", () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    const store = storeApi.create(doc);
    const s = store.getState();
    expect(s.doc).toBe(doc);
    expect(s.tool).toBe('pen');
    expect(s.activeLayerId).toBe('l1');
    expect(s.activeFrame).toBe(0);
    expect(s.dirty).toBe(false);
    expect(s.revision).toBe(0);
    expect(s.selection).toBeNull();
    expect(s.hover).toBeNull();
    expect(s.notice).toBeNull();
    expect(s.toolOptions).toEqual(DEFAULT_TOOL_OPTIONS);
    expect(s.primary).toEqual(DEFAULT_PRIMARY);
    expect(s.secondary).toEqual(DEFAULT_SECONDARY);
    expect(s.view).toEqual(DEFAULT_VIEW);
    expect(s.onion).toEqual(DEFAULT_ONION);
    expect(s.preview).toEqual(DEFAULT_PREVIEW);
    expect(s.effects).toEqual(DEFAULT_EFFECTS);
    expect(store.history.doc).toBe(doc);
    expect(store.history.undoDepth()).toBe(0);
  });

  it('initialState의 activeLayerId는 맨 위 레이어이고, 레이어나 프레임이 없는 문서는 Error다', () => {
    const doc = docWith(3, 2);
    expect(storeApi.initialState(doc).activeLayerId).toBe('l3');
    expect(storeApi.create(doc).getState().activeLayerId).toBe('l3');
    const noLayers: PixelDocument = { ...documentApi.create({ width: 2, height: 2 }), layers: [] };
    expect(() => storeApi.initialState(noLayers)).toThrow(Error);
    const noFrames: PixelDocument = { ...documentApi.create({ width: 2, height: 2 }), frames: [] };
    expect(() => storeApi.create(noFrames)).toThrow(Error);
  });
});

describe('히스토리 알림', () => {
  it("store.history.execute(명령) 뒤 구독자는 keys에 'doc'과 'revision'이 있는 알림을 한 번 받고 dirty true, revision 1이다", () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    const store = storeApi.create(doc);
    const { changes } = record(store);
    const cmd = nonNull(commandsApi.rename(doc, 'hero'));
    store.history.execute(cmd);

    expect(changes).toHaveLength(1);
    const c = changes[0];
    expect(c.keys.has('doc')).toBe(true);
    expect(c.keys.has('revision')).toBe(true);
    expect(c.keys.has('dirty')).toBe(true);
    expect(c.doc).toEqual({ kinds: ['meta'] });
    expect(c.live).toBe(false);
    expect(store.getState().dirty).toBe(true);
    expect(store.getState().revision).toBe(1);
    expect(store.getState().doc.name).toBe('hero');
  });

  it('트랜잭션 commit·undo·redo도 알림마다 revision을 1씩 올리고, undo 뒤 셀은 작업 전 사본과 같다', () => {
    const doc = documentApi.create({ width: 3, height: 2 });
    const store = storeApi.create(doc);
    const { changes } = record(store);
    const cel = documentApi.getCel(doc, 'l1', 'f1');
    const before = bufferApi.clone(cel);

    const tx = store.history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, LEGEND.K);
    bufferApi.set(tx.cel('l1', 'f1'), 2, 1, LEGEND.C);
    // 트랜잭션 진행 중에는 히스토리 알림이 없다
    expect(changes).toHaveLength(0);
    tx.commit();
    expect(changes).toHaveLength(1);
    expect(changes[0].doc?.kinds).toEqual(['pixels']);
    expect(changes[0].doc?.regions).toEqual([{ layerId: 'l1', frameId: 'f1', rect: { x: 0, y: 0, w: 3, h: 2 } }]);
    expect(toRows(cel)).toEqual(['K..', '..C']);
    expect(store.getState().revision).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(bufferApi.equals(cel, before)).toBe(true);
    expect(toRows(cel)).toEqual(['...', '...']);
    expect(store.getState().revision).toBe(2);
    expect(store.history.redo()).toBe(true);
    expect(toRows(cel)).toEqual(['K..', '..C']);
    expect(store.getState().revision).toBe(3);
    expect(changes).toHaveLength(3);
    // 이미 dirty인 상태에서도 문서 변경 알림의 keys에는 명세대로 'doc'·'revision'·'dirty'가 모두 있다
    expect(store.getState().dirty).toBe(true);
    for (const c of changes) {
      expect(c.keys.has('doc')).toBe(true);
      expect(c.keys.has('revision')).toBe(true);
      expect(c.keys.has('dirty')).toBe(true);
      expect(c.live).toBe(false);
    }
  });

  it('새로 추가한 레이어가 활성일 때 undo하면 activeLayerId가 남아 있는 레이어 id로 바뀐다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.addLayer(doc, 1));
    store.set({ activeLayerId: 'l2' });
    expect(store.getState().activeLayerId).toBe('l2');
    const { changes } = record(store);

    expect(store.history.undo()).toBe(true);
    expect(store.getState().activeLayerId).toBe('l1');
    expect(changes).toHaveLength(1);
    expect(changes[0].keys.has('activeLayerId')).toBe(true);
    expect(changes[0].doc?.kinds).toEqual(['layers', 'pixels']);

    // 다시 실행해도 활성 레이어는 남아 있던 l1 그대로다
    store.history.redo();
    expect(store.getState().activeLayerId).toBe('l1');
  });

  it('가운데 활성 레이어를 지우면 같은 인덱스의 레이어, 맨 위 활성 레이어를 지우면 새 맨 위 레이어가 활성이다', () => {
    const doc = docWith(4, 1);
    const store = storeApi.create(doc);
    store.set({ activeLayerId: 'l2' });
    store.history.execute(nonNull(commandsApi.removeLayer(doc, 'l2')));
    // [l1, l3, l4]에서 인덱스 1은 l3(맨 위 l4가 아니다)
    expect(store.getState().activeLayerId).toBe('l3');

    // 활성 레이어를 옮긴 뒤 지우면 옮긴 위치(인덱스 0)를 기준으로 고른다: [l1, l3, l4] → [l3, l1, l4] → [l1, l4]
    store.history.execute(nonNull(commandsApi.moveLayer(doc, 'l3', 0)));
    store.history.execute(nonNull(commandsApi.removeLayer(doc, 'l3')));
    expect(store.getState().activeLayerId).toBe('l1');

    store.set({ activeLayerId: 'l4' });
    store.history.execute(nonNull(commandsApi.removeLayer(doc, 'l4')));
    // [l1]에는 인덱스 1이 없어 맨 위 레이어가 활성이 된다
    expect(store.getState().activeLayerId).toBe('l1');

    // 활성이 아닌 레이어를 옮겨도 활성 레이어 id는 그대로다
    store.history.undo();
    expect(layerIdsOf(doc)).toEqual(['l1', 'l4']);
    expect(store.getState().activeLayerId).toBe('l1');
    store.history.execute(nonNull(commandsApi.moveLayer(doc, 'l4', 0)));
    expect(store.getState().activeLayerId).toBe('l1');
  });

  it('activeFrame 1에서 duplicateFrame을 undo해 프레임이 1개가 되면 activeFrame은 0이다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.duplicateFrame(doc, 0));
    store.set({ activeFrame: 1 });
    expect(store.getState().activeFrame).toBe(1);
    const { changes } = record(store);

    store.history.undo();
    expect(doc.frames).toHaveLength(1);
    expect(store.getState().activeFrame).toBe(0);
    expect(changes[0].keys.has('activeFrame')).toBe(true);
  });

  it('선택 영역은 문서 안으로 잘린 채로 유지된다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.set({ selection: { x: 2, y: 2, w: 3, h: 3 } });
    const sel = store.getState().selection;
    store.history.execute(nonNull(commandsApi.rename(doc, 'a')));
    // 문서 크기가 그대로면 같은 선택 영역 객체가 남는다
    expect(store.getState().selection).toBe(sel);
  });
});

describe('set', () => {
  it('set({activeFrame: 99})는 마지막 프레임 인덱스로 잘리고, 현재와 같은 값으로 set하면 구독자가 불리지 않는다', () => {
    const doc = docWith(1, 3);
    const store = storeApi.create(doc);
    const { changes } = record(store);

    store.set({ activeFrame: 99 });
    expect(store.getState().activeFrame).toBe(2);
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys]).toEqual(['activeFrame']);
    expect(changes[0].doc).toBeNull();
    expect(changes[0].live).toBe(false);

    store.set({ activeFrame: 2 });
    store.set({ activeFrame: 99 });
    store.set({ tool: 'pen' });
    store.set({});
    expect(changes).toHaveLength(1);

    store.set({ activeFrame: -4 });
    expect(store.getState().activeFrame).toBe(0);
    expect(changes).toHaveLength(2);
  });

  it('값이 바뀐 키만 알리고 revision·dirty는 바꾸지 않는다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    const { changes } = record(store);
    const s0 = store.getState();
    store.set({ tool: 'fill', primary: s0.primary, view: { ...DEFAULT_VIEW, zoom: 12 } });
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys].sort()).toEqual(['tool', 'view']);
    const s1 = store.getState();
    expect(s1.tool).toBe('fill');
    expect(s1.view.zoom).toBe(12);
    expect(s1.revision).toBe(0);
    expect(s1.dirty).toBe(false);
    // 바뀌지 않은 값은 같은 객체로 남는다
    expect(s1.primary).toBe(s0.primary);
    expect(s1.toolOptions).toBe(s0.toolOptions);
    // 이전 상태 객체는 바뀌지 않는다
    expect(s0.tool).toBe('pen');
  });

  it('patch에 doc·dirty·revision이 들어 있어도 무시한다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    const other = documentApi.create({ width: 4, height: 4 });
    const tool: ToolId = 'eraser';
    const patch = { tool, doc: other, dirty: true, revision: 50 };
    store.set(patch);
    const s = store.getState();
    expect(s.tool).toBe('eraser');
    expect(s.doc).toBe(doc);
    expect(s.dirty).toBe(false);
    expect(s.revision).toBe(0);
  });

  it('없는 레이어 id를 활성으로 set하면 기존 활성 레이어가 남고 알림이 없다', () => {
    const doc = docWith(2, 1);
    const store = storeApi.create(doc);
    const { changes } = record(store);
    store.set({ activeLayerId: 'l9' });
    expect(store.getState().activeLayerId).toBe('l2');
    expect(changes).toHaveLength(0);
    store.set({ activeLayerId: 'l1' });
    expect(store.getState().activeLayerId).toBe('l1');
    expect(changes).toHaveLength(1);
  });

  it('selection은 문서 안으로 자르고, 겹치지 않으면 null이다. hover는 문서 밖 좌표도 그대로 둔다', () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    const store = storeApi.create(doc);
    store.set({ selection: { x: -2, y: 30, w: 10, h: 10 } });
    expect(store.getState().selection).toEqual({ x: 0, y: 30, w: 8, h: 2 });
    store.set({ selection: { x: 40, y: 0, w: 4, h: 4 } });
    expect(store.getState().selection).toBeNull();
    const inside = { x: 1, y: 1, w: 2, h: 2 };
    store.set({ selection: inside });
    expect(store.getState().selection).toBe(inside);
    store.set({ hover: { x: -3, y: 40 } });
    expect(store.getState().hover).toEqual({ x: -3, y: 40 });
    store.set({ selection: null, hover: null });
    expect(store.getState().selection).toBeNull();
    expect(store.getState().hover).toBeNull();
  });

  it('1×1 문서에서 activeFrame과 selection이 문서 범위로 잘린다', () => {
    const doc = documentApi.create({ width: 1, height: 1 });
    const store = storeApi.create(doc);
    store.set({ activeFrame: 3, selection: { x: 0, y: 0, w: 5, h: 5 } });
    expect(store.getState().activeFrame).toBe(0);
    expect(store.getState().selection).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});

describe('replaceDocument', () => {
  it("replaceDocument 뒤 undoDepth 0, dirty false이고 알림의 doc.kinds에 'replace'가 있으며, 이전 히스토리에 execute해도 알림이 오지 않는다", () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    const store = storeApi.create(doc);
    store.history.execute(nonNull(commandsApi.rename(doc, 'old')));
    store.set({ selection: { x: 0, y: 0, w: 4, h: 4 }, hover: { x: 1, y: 1 }, tool: 'fill' });
    expect(store.getState().dirty).toBe(true);
    const oldHistory = store.history;
    const revisionBefore = store.getState().revision;
    const { changes } = record(store);

    const next = docWith(2, 3, 16, 16);
    store.replaceDocument(next);

    expect(store.history).not.toBe(oldHistory);
    expect(store.history.doc).toBe(next);
    expect(store.history.undoDepth()).toBe(0);
    const s = store.getState();
    expect(s.doc).toBe(next);
    expect(s.dirty).toBe(false);
    expect(s.revision).toBe(revisionBefore + 1);
    expect(s.activeLayerId).toBe('l2');
    expect(s.activeFrame).toBe(0);
    expect(s.selection).toBeNull();
    expect(s.hover).toBeNull();
    // 문서 밖 편집 상태는 유지한다
    expect(s.tool).toBe('fill');
    expect(changes).toHaveLength(1);
    expect(changes[0].doc?.kinds).toContain('replace');
    expect(changes[0].keys.has('doc')).toBe(true);
    expect(changes[0].keys.has('dirty')).toBe(true);
    expect(changes[0].live).toBe(false);

    // 옛 히스토리에 명령을 실행해도 저장소는 알리지 않는다
    oldHistory.execute(nonNull(commandsApi.rename(doc, 'ignored')));
    expect(changes).toHaveLength(1);
    expect(store.getState().revision).toBe(revisionBefore + 1);
    expect(store.getState().dirty).toBe(false);

    // 새 히스토리의 변경은 알린다
    store.history.execute(nonNull(commandsApi.rename(next, 'new')));
    expect(changes).toHaveLength(2);
    expect(store.getState().dirty).toBe(true);
  });

  it('획 도중 문서를 바꾸면 옛 트랜잭션을 취소해 옛 셀을 되돌린다', () => {
    const doc = documentApi.create({ width: 2, height: 1 });
    const store = storeApi.create(doc);
    const tx = store.history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 0, LEGEND.C);
    store.replaceDocument(documentApi.create({ width: 4, height: 4 }));
    expect(tx.isActive()).toBe(false);
    expect(toRows(documentApi.getCel(doc, 'l1', 'f1'))).toEqual(['..']);
  });

  it('레이어가 없는 문서로 바꾸려 하면 Error를 던지고 현재 문서와 히스토리를 유지한다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    const history = store.history;
    const bad: PixelDocument = { ...documentApi.create({ width: 2, height: 2 }), layers: [] };
    expect(() => store.replaceDocument(bad)).toThrow(Error);
    expect(store.getState().doc).toBe(doc);
    expect(store.history).toBe(history);
    const { changes } = record(store);
    store.history.execute(nonNull(commandsApi.rename(doc, 'still')));
    expect(changes).toHaveLength(1);
  });
});

describe('markSaved와 notifyLivePixels', () => {
  it('markSaved 뒤 dirty false, 그다음 문서 변경 뒤 true다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.history.execute(nonNull(commandsApi.rename(doc, 'a')));
    expect(store.getState().dirty).toBe(true);
    const { changes } = record(store);

    store.markSaved();
    expect(store.getState().dirty).toBe(false);
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys]).toEqual(['dirty']);
    expect(changes[0].doc).toBeNull();

    // 이미 저장된 상태에서 다시 부르면 알리지 않는다
    store.markSaved();
    expect(changes).toHaveLength(1);

    store.history.execute(nonNull(commandsApi.rename(doc, 'b')));
    expect(store.getState().dirty).toBe(true);
    // 실행 취소로 문서가 바뀌어도 dirty다
    store.markSaved();
    store.history.undo();
    expect(store.getState().dirty).toBe(true);
  });

  it('notifyLivePixels는 live true 알림을 보내고 revision을 바꾸지 않는다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    const { changes } = record(store);
    store.notifyLivePixels();
    expect(changes).toHaveLength(1);
    expect(changes[0].live).toBe(true);
    expect([...changes[0].keys]).toEqual(['doc']);
    expect(changes[0].doc).toEqual({ kinds: ['pixels'] });
    expect(store.getState().revision).toBe(0);
    expect(store.getState().dirty).toBe(false);
  });
});

describe('markDirty(개정 3)', () => {
  it("dirty가 false인 저장소에서 markDirty()를 부르면 getState().dirty가 true이고, 구독자가 알림 한 번을 받으며 그 알림은 keys가 'dirty' 하나뿐, doc null, live false다", () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    const before = store.getState();
    expect(before.dirty).toBe(false);
    const { changes } = record(store);

    store.markDirty();

    const after = store.getState();
    expect(after.dirty).toBe(true);
    // 상태는 새 객체로 바뀌고 이전 상태 객체는 그대로다
    expect(after).not.toBe(before);
    expect(before.dirty).toBe(false);
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys]).toEqual(['dirty']);
    expect(changes[0].doc).toBeNull();
    expect(changes[0].live).toBe(false);
  });

  it('1×1 문서에서도 markDirty()는 dirty를 true로 바꾸고 알림 한 번을 보낸다', () => {
    const store = storeApi.create(documentApi.create({ width: 1, height: 1 }));
    const { changes } = record(store);
    store.markDirty();
    expect(store.getState().dirty).toBe(true);
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys]).toEqual(['dirty']);
  });

  it('markDirty() 전후로 revision, history.undoDepth()·redoDepth(), doc 객체가 같다', () => {
    const doc = documentApi.create({ width: 3, height: 1, name: 'start' });
    const store = storeApi.create(doc);
    store.history.execute(nonNull(commandsApi.rename(doc, 'a')));
    const tx = store.history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 0, LEGEND.K);
    tx.commit();
    // 실행 취소 1단계·다시 실행 1단계가 남은 상태를 만든 뒤 저장해 dirty를 false로 둔다
    expect(store.history.undo()).toBe(true);
    store.markSaved();
    store.set({ tool: 'fill', selection: { x: 0, y: 0, w: 2, h: 1 } });
    const cel = documentApi.getCel(doc, 'l1', 'f1');
    expect(toRows(cel)).toEqual(['...']);

    const s0 = store.getState();
    const history0 = store.history;
    expect(s0.dirty).toBe(false);
    // execute·commit·undo 알림마다 1씩 올라 3이다
    expect(s0.revision).toBe(3);
    expect(history0.undoDepth()).toBe(1);
    expect(history0.redoDepth()).toBe(1);

    store.markDirty();

    const s1 = store.getState();
    expect(s1.dirty).toBe(true);
    expect(s1.revision).toBe(3);
    expect(s1.doc).toBe(doc);
    expect(store.history).toBe(history0);
    expect(store.history.undoDepth()).toBe(1);
    expect(store.history.redoDepth()).toBe(1);
    // dirty 밖의 상태 값은 같은 값(같은 객체)으로 남는다
    expect(s1.tool).toBe('fill');
    expect(s1.selection).toBe(s0.selection);
    expect(s1.activeLayerId).toBe(s0.activeLayerId);
    expect(s1.activeFrame).toBe(s0.activeFrame);
    expect(s1.toolOptions).toBe(s0.toolOptions);
    expect(s1.primary).toBe(s0.primary);
    expect(s1.secondary).toBe(s0.secondary);
    expect(s1.view).toBe(s0.view);
    expect(s1.onion).toBe(s0.onion);
    expect(s1.preview).toBe(s0.preview);
    expect(s1.effects).toBe(s0.effects);
    expect(s1.hover).toBe(s0.hover);
    expect(s1.notice).toBe(s0.notice);
    expect(toRows(cel)).toEqual(['...']);

    // 다시 실행 기록이 남아 있어 redo가 획을 되살리고, undo 두 번이면 처음 문서로 돌아간다
    expect(store.history.redo()).toBe(true);
    expect(toRows(cel)).toEqual(['.K.']);
    expect(store.history.undo()).toBe(true);
    expect(store.history.undo()).toBe(true);
    expect(toRows(cel)).toEqual(['...']);
    expect(doc.name).toBe('start');
    expect(store.history.undo()).toBe(false);
  });

  it('명령을 실행해 dirty가 이미 true일 때 markDirty()는 구독자를 부르지 않고 상태 객체도 그대로다', () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.history.execute(nonNull(commandsApi.rename(doc, 'run')));
    expect(store.getState().dirty).toBe(true);
    const s0 = store.getState();
    const { changes } = record(store);

    store.markDirty();
    store.markDirty();

    expect(changes).toHaveLength(0);
    expect(store.getState()).toBe(s0);
    expect(store.getState().revision).toBe(1);
  });

  it("replaceDocument(새 문서) 뒤 markDirty()를 부르면 dirty가 true이고, 이어서 markSaved()를 부르면 dirty가 false가 되며 keys {'dirty'} 알림이 한 번 온다", () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);
    store.history.execute(nonNull(commandsApi.rename(doc, 'old')));
    const next = docWith(2, 2, 16, 16);
    store.replaceDocument(next);
    expect(store.getState().dirty).toBe(false);
    const revisionAfterReplace = store.getState().revision;
    const { changes } = record(store);

    store.markDirty();
    expect(store.getState().dirty).toBe(true);
    expect(store.getState().doc).toBe(next);
    expect(store.getState().revision).toBe(revisionAfterReplace);
    // 복원 표시는 새 히스토리에 실행 취소 단계를 만들지 않는다
    expect(store.history.doc).toBe(next);
    expect(store.history.undoDepth()).toBe(0);
    expect(store.history.redoDepth()).toBe(0);
    expect(changes).toHaveLength(1);
    expect([...changes[0].keys]).toEqual(['dirty']);
    expect(changes[0].doc).toBeNull();
    expect(changes[0].live).toBe(false);

    store.markSaved();
    expect(store.getState().dirty).toBe(false);
    expect(changes).toHaveLength(2);
    expect([...changes[1].keys]).toEqual(['dirty']);
    expect(changes[1].doc).toBeNull();
    expect(changes[1].live).toBe(false);

    // 새 히스토리의 명령 뒤에는 다시 dirty다
    store.history.execute(nonNull(commandsApi.rename(next, 'new')));
    expect(store.getState().dirty).toBe(true);
    expect(changes).toHaveLength(3);
  });

  it("dirty가 이미 true인 상태에서 명령을 실행해 받은 히스토리 알림의 keys에 'doc'·'revision'·'dirty'가 모두 있다(계약 StoreChange.keys 주석)", () => {
    const doc = documentApi.create({ width: 8, height: 8 });
    const store = storeApi.create(doc);

    // 명령으로 dirty가 된 경우
    store.history.execute(nonNull(commandsApi.rename(doc, 'a')));
    expect(store.getState().dirty).toBe(true);
    const first = record(store);
    store.history.execute(nonNull(commandsApi.rename(doc, 'b')));
    expect(first.changes).toHaveLength(1);
    expect(first.changes[0].keys.has('doc')).toBe(true);
    expect(first.changes[0].keys.has('revision')).toBe(true);
    expect(first.changes[0].keys.has('dirty')).toBe(true);
    expect(first.changes[0].doc).toEqual({ kinds: ['meta'] });
    expect(first.changes[0].live).toBe(false);
    first.stop();

    // markDirty로 dirty가 된 경우(복원 직후 첫 편집)
    const restored = documentApi.create({ width: 4, height: 4 });
    store.replaceDocument(restored);
    store.markDirty();
    expect(store.getState().dirty).toBe(true);
    const second = record(store);
    store.history.execute(nonNull(commandsApi.rename(restored, 'c')));
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0].keys.has('doc')).toBe(true);
    expect(second.changes[0].keys.has('revision')).toBe(true);
    expect(second.changes[0].keys.has('dirty')).toBe(true);
    expect(store.getState().dirty).toBe(true);
  });

  it('markDirty 알림에서 한 구독자가 예외를 던져도 나머지 구독자는 구독 순서대로 알림을 받고, dirty는 이미 true다', () => {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const order: string[] = [];
    store.subscribe(() => order.push('A'));
    store.subscribe(() => {
      throw new Error('메뉴 오류');
    });
    store.subscribe(() => order.push(`C:${String(store.getState().dirty)}`));

    expect(() => store.markDirty()).toThrow('메뉴 오류');
    expect(order).toEqual(['A', 'C:true']);
    expect(store.getState().dirty).toBe(true);
  });
});

describe('subscribe', () => {
  it('구독 순서대로 부르고, 해제한 구독자는 부르지 않는다', () => {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const order: string[] = [];
    const stopA = store.subscribe(() => order.push('A'));
    store.subscribe(() => order.push('B'));
    store.set({ tool: 'fill' });
    expect(order).toEqual(['A', 'B']);
    stopA();
    stopA();
    store.set({ tool: 'line' });
    expect(order).toEqual(['A', 'B', 'B']);
  });

  it('같은 함수를 두 번 구독해도 해제 함수는 자기 구독만 지운다', () => {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    let calls = 0;
    const listener = (): void => {
      calls++;
    };
    const stop1 = store.subscribe(listener);
    store.subscribe(listener);
    store.set({ tool: 'fill' });
    expect(calls).toBe(2);
    stop1();
    store.set({ tool: 'line' });
    expect(calls).toBe(3);
  });

  it('한 구독자가 예외를 던져도 나머지 구독자는 알림을 받고, 상태는 이미 바뀌어 있다', () => {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const seen: string[] = [];
    store.subscribe(() => {
      throw new Error('패널 오류');
    });
    store.subscribe(() => seen.push(store.getState().tool));
    expect(() => store.set({ tool: 'ellipse' })).toThrow('패널 오류');
    expect(seen).toEqual(['ellipse']);
    expect(store.getState().tool).toBe('ellipse');
  });

  it('알림 안에서 set을 불러도 다음 구독자는 최신 상태를 읽는다', () => {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const seen: string[] = [];
    store.subscribe((c) => {
      if (c.keys.has('tool') && store.getState().tool === 'fill') store.set({ tool: 'eyedropper' });
    });
    store.subscribe(() => seen.push(store.getState().tool));
    store.set({ tool: 'fill' });
    expect(store.getState().tool).toBe('eyedropper');
    expect(seen).toEqual(['eyedropper', 'eyedropper']);
  });
});
