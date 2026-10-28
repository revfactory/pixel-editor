import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionsApi } from './actions';
import { bufferApi } from './buffer';
import { colorApi } from './color';
import { commandsApi } from './commands';
import { documentApi } from './document';
import { storeApi } from './store';
import { DEFAULT_PALETTE, DEFAULT_VIEW } from './types';
import type { CoreAction, EditorStore, PixelBuffer, PixelDocument, RGBA } from './types';

// ─────────────────────────────────────────────────────────────
// 도우미. 화소 기대값은 ASCII 격자로 손으로 적는다(구현과 같은 계산으로 만들지 않는다)
// ─────────────────────────────────────────────────────────────

const BODY: RGBA = { r: 200, g: 100, b: 50, a: 255 };
const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const MAGENTA: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }; // #c808f8
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 };

const LEGEND: Readonly<Record<string, RGBA>> = { '.': CLEAR, '#': BODY, k: BLACK, c: CYAN, m: MAGENTA };

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      data.set([c.r, c.g, c.b, c.a], (y * width + x) * 4);
    }
  });
  return { width, height, data };
}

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

/** layers×frames 문서. 레이어 id l1..(0번이 맨 아래), 프레임 id f1.. */
function makeDoc(width: number, height: number, layers = 1, frames = 1): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let i = 1; i < layers; i++) commandsApi.addLayer(doc, doc.layers.length).apply(doc);
  for (let i = 1; i < frames; i++) commandsApi.addFrame(doc, doc.frames.length).apply(doc);
  return doc;
}

/** 저장소를 만들기 전 문서에 직접 칠한다(테스트 준비용) */
function paint(doc: PixelDocument, layerIndex: number, frameIndex: number, rows: readonly string[]): void {
  documentApi.celAt(doc, layerIndex, frameIndex).data.set(grid(rows).data);
}

function rowsOf(store: EditorStore, layerIndex: number, frameIndex: number): string[] {
  return toRows(documentApi.celAt(store.getState().doc, layerIndex, frameIndex));
}

function allCelRows(store: EditorStore): string[][] {
  const doc = store.getState().doc;
  const out: string[][] = [];
  for (let l = 0; l < doc.layers.length; l++) {
    for (let f = 0; f < doc.frames.length; f++) out.push(rowsOf(store, l, f));
  }
  return out;
}

/** 활성 셀에 화소 하나를 트랜잭션으로 칠하고 확정한다(획 하나) */
function strokePixel(store: EditorStore, x: number, y: number, color: RGBA): void {
  const s = store.getState();
  const tx = store.history.beginTransaction('테스트 획');
  bufferApi.set(tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id), x, y, color);
  tx.commit();
}

function act(store: EditorStore, action: CoreAction) {
  return actionsApi.apply(store, action);
}

function paletteHex(store: EditorStore): string[] {
  return store.getState().doc.palette.map((c) => colorApi.toHex(c));
}

/** 범례 문자별 개수(모든 셀 합) */
function tally(cels: readonly (readonly string[])[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const rows of cels) for (const row of rows) for (const ch of row) out[ch] = (out[ch] ?? 0) + 1;
  return out;
}

// ─────────────────────────────────────────────────────────────
// 1. 모든 type 표
// ─────────────────────────────────────────────────────────────

type ActionType = CoreAction['type'];
type ActionOf<T extends ActionType> = Extract<CoreAction, { readonly type: T }>;

// 매핑 타입이라 CoreAction에 type이 늘면 이 표가 타입 검사에서 실패한다.
// 두 번째 값은 새 저장소(32×32, 레이어 1개, 프레임 1개)에 apply했을 때 기대하는 ok다
const EXAMPLES: { readonly [K in ActionType]: readonly [ActionOf<K>, boolean] } = {
  'tool.select': [{ type: 'tool.select', tool: 'fill' }, true],
  'toolOptions.set': [{ type: 'toolOptions.set', patch: { brushSize: 2 } }, true],
  'color.setPrimary': [{ type: 'color.setPrimary', color: { r: 1, g: 2, b: 3, a: 255 } }, true],
  'color.setSecondary': [{ type: 'color.setSecondary', color: { r: 4, g: 5, b: 6, a: 255 } }, true],
  'color.swap': [{ type: 'color.swap' }, true],
  'edit.undo': [{ type: 'edit.undo' }, false],
  'edit.redo': [{ type: 'edit.redo' }, false],
  'selection.set': [{ type: 'selection.set', rect: { x: 0, y: 0, w: 4, h: 4 } }, true],
  'selection.selectAll': [{ type: 'selection.selectAll' }, true],
  'selection.clear': [{ type: 'selection.clear' }, true],
  'selection.delete': [{ type: 'selection.delete' }, false],
  'document.new': [{ type: 'document.new', options: { width: 16, height: 16 } }, true],
  'document.replace': [{ type: 'document.replace', doc: documentApi.create({ width: 8, height: 8 }) }, true],
  'document.rename': [{ type: 'document.rename', name: 'hero' }, true],
  'layer.add': [{ type: 'layer.add' }, true],
  'layer.remove': [{ type: 'layer.remove' }, false],
  'layer.move': [{ type: 'layer.move', layerId: 'l1', toIndex: 0 }, true],
  'layer.select': [{ type: 'layer.select', layerId: 'l1' }, true],
  'layer.setProps': [{ type: 'layer.setProps', props: { name: '몸' } }, true],
  'frame.add': [{ type: 'frame.add' }, true],
  'frame.duplicate': [{ type: 'frame.duplicate' }, true],
  'frame.remove': [{ type: 'frame.remove' }, false],
  'frame.move': [{ type: 'frame.move', from: 0, to: 0 }, true],
  'frame.select': [{ type: 'frame.select', index: 0 }, true],
  'frame.prev': [{ type: 'frame.prev' }, true],
  'frame.next': [{ type: 'frame.next' }, true],
  'frame.setDuration': [{ type: 'frame.setDuration', ms: 120 }, true],
  'palette.add': [{ type: 'palette.add', color: { r: 0x12, g: 0x34, b: 0x56, a: 255 } }, true],
  'palette.remove': [{ type: 'palette.remove', index: 0 }, true],
  'palette.move': [{ type: 'palette.move', from: 0, to: 1 }, true],
  'palette.update': [{ type: 'palette.update', index: 0, color: { r: 1, g: 1, b: 1, a: 255 } }, true],
  'palette.set': [{ type: 'palette.set', colors: [BLACK, CYAN] }, true],
  'view.set': [{ type: 'view.set', patch: { zoom: 4 } }, true],
  'view.zoomIn': [{ type: 'view.zoomIn' }, true],
  'view.zoomOut': [{ type: 'view.zoomOut' }, true],
  'view.toggleGrid': [{ type: 'view.toggleGrid' }, true],
  'hover.set': [{ type: 'hover.set', point: { x: 3, y: 4 } }, true],
  'onion.toggle': [{ type: 'onion.toggle' }, true],
  'onion.set': [{ type: 'onion.set', patch: { before: 2 } }, true],
  'preview.togglePlay': [{ type: 'preview.togglePlay' }, true],
  'preview.set': [{ type: 'preview.set', patch: { scale: 4 } }, true],
  'effects.set': [{ type: 'effects.set', patch: { scope: 'all' } }, true],
  'outline.apply': [{ type: 'outline.apply' }, true],
  'colorReplace.apply': [{ type: 'colorReplace.apply' }, true],
  'notice.show': [{ type: 'notice.show', level: 'info', text: '안내' }, true],
  'notice.clear': [{ type: 'notice.clear' }, true],
};

describe('CoreAction의 모든 type마다 예시 액션 하나씩을 새 저장소에 apply해도 예외가 나지 않고 ActionResult를 돌려준다(테스트에 type 목록을 표로 둔다)', () => {
  const rows = Object.entries(EXAMPLES).map(([type, [action, ok]]) => ({ type, action, ok }));

  it('표에 type이 46개 있다', () => {
    expect(rows.length).toBe(46);
  });

  it.each(rows)('$type', ({ type, action, ok }) => {
    expect(action.type).toBe(type);
    const store = storeApi.create(makeDoc(32, 32));
    // 예외가 나면 이 줄에서 테스트가 실패한다
    const result = actionsApi.apply(store, action);
    expect(typeof result.ok).toBe('boolean');
    expect(result.ok).toBe(ok);
    if (result.message !== undefined) expect(typeof result.message).toBe('string');
  });
});

// ─────────────────────────────────────────────────────────────
// 2. never 검사
// ─────────────────────────────────────────────────────────────

describe("actions.ts의 switch는 default에서 never 검사를 한다(파일:줄로 확인)", () => {
  it('default 분기에 action을 never 타입 변수에 넣는 줄이 있다', () => {
    const source = readFileSync(new URL('./actions.ts', import.meta.url), 'utf8');
    const lines = source.split('\n');
    const switchLine = lines.findIndex((l) => l.includes('switch (action.type)'));
    expect(switchLine).toBeGreaterThan(0);
    const defaultLine = lines.findIndex((l, i) => i > switchLine && /^\s*default: \{\s*$/.test(l));
    expect(defaultLine).toBeGreaterThan(switchLine);
    const body = lines.slice(defaultLine, defaultLine + 4).join('\n');
    expect(body).toMatch(/const \w+: never = action;/);
  });

  it('타입 밖 type(디버그 훅 JSON 등)이 들어와도 예외 없이 ok false를 돌려준다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    const bogus: CoreAction = JSON.parse('{"type":"layer.explode"}');
    const r = actionsApi.apply(store, bogus);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('layer.explode');
    const nothing: CoreAction = JSON.parse('null');
    expect(actionsApi.apply(store, nothing).ok).toBe(false);
  });

  it('처리 중 예외(구독자 오류 등)는 잡아서 ok false와 message로 돌려준다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    store.subscribe(() => {
      throw new Error('패널 오류');
    });
    // 예외가 밖으로 나오면 이 줄에서 테스트가 실패한다
    const r = actionsApi.apply(store, { type: 'color.swap' });
    expect(r.ok).toBe(false);
    expect(r.message).toBe('패널 오류');
  });
});

// ─────────────────────────────────────────────────────────────
// 3. 레이어
// ─────────────────────────────────────────────────────────────

describe('레이어 액션', () => {
  it("layer.add 뒤 레이어가 2개이고 새 레이어가 활성이며 이름이 '레이어 2'다. edit.undo 뒤 레이어 1개이고 activeLayerId가 남은 레이어다", () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'layer.add' })).toEqual({ ok: true });
    const s = store.getState();
    expect(s.doc.layers.length).toBe(2);
    expect(s.doc.layers[1].id).toBe(s.activeLayerId);
    expect(s.doc.layers[1].name).toBe('레이어 2');
    expect(s.activeLayerId).not.toBe('l1');

    expect(act(store, { type: 'edit.undo' }).ok).toBe(true);
    const u = store.getState();
    expect(u.doc.layers.length).toBe(1);
    expect(u.activeLayerId).toBe(u.doc.layers[0].id);
  });

  it('layer.add는 활성 레이어 바로 위에 넣는다(맨 위가 아닌 레이어가 활성일 때)', () => {
    const store = storeApi.create(makeDoc(4, 4, 3));
    act(store, { type: 'layer.select', layerId: 'l1' });
    act(store, { type: 'layer.add' });
    const ids = store.getState().doc.layers.map((l) => l.id);
    expect(ids).toEqual(['l1', 'l4', 'l2', 'l3']);
    expect(store.getState().activeLayerId).toBe('l4');
  });

  it('layer.remove는 마지막 1개면 ok false, 없는 레이어면 ok false', () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'layer.remove' }).ok).toBe(false);
    expect(act(store, { type: 'layer.remove', layerId: 'l9' }).ok).toBe(false);
    expect(store.getState().doc.layers.length).toBe(1);
    expect(store.history.undoDepth()).toBe(0);
  });

  it('layer.move·layer.select와 없는 레이어 처리', () => {
    const store = storeApi.create(makeDoc(4, 4, 3));
    expect(act(store, { type: 'layer.move', layerId: 'l1', toIndex: 2 }).ok).toBe(true);
    expect(store.getState().doc.layers.map((l) => l.id)).toEqual(['l2', 'l3', 'l1']);
    expect(act(store, { type: 'layer.select', layerId: 'l9' }).ok).toBe(false);
    expect(act(store, { type: 'layer.move', layerId: 'l9', toIndex: 0 }).ok).toBe(false);
    act(store, { type: 'edit.undo' });
    expect(store.getState().doc.layers.map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
  });
});

// ─────────────────────────────────────────────────────────────
// 4. 프레임
// ─────────────────────────────────────────────────────────────

describe('프레임 액션', () => {
  it('프레임 1개 문서에서 frame.duplicate를 5번 하면 프레임 6개, activeFrame 5이고 각 사본 셀은 복제 시점 원본과 같다', () => {
    const store = storeApi.create(makeDoc(6, 1));
    strokePixel(store, 0, 0, BODY);
    // 복제할 때마다 새 활성 프레임(사본)에 화소를 하나 더 칠한다. 사본에 칠해도 원본이 바뀌지 않아야 한다
    for (let i = 1; i <= 5; i++) {
      expect(act(store, { type: 'frame.duplicate' }).ok).toBe(true);
      expect(store.getState().activeFrame).toBe(i);
      if (i < 5) strokePixel(store, i, 0, BODY);
    }
    const s = store.getState();
    expect(s.doc.frames.length).toBe(6);
    expect(s.activeFrame).toBe(5);
    expect([0, 1, 2, 3, 4, 5].map((f) => rowsOf(store, 0, f))).toEqual([
      ['#.....'],
      ['##....'],
      ['###...'],
      ['####..'],
      ['#####.'],
      ['#####.'],
    ]);
  });

  it('획 도중 frame.duplicate를 하면 획을 취소한 뒤 복제해 사본에 확정되지 않은 화소가 들어가지 않는다', () => {
    const store = storeApi.create(makeDoc(3, 1));
    strokePixel(store, 0, 0, BODY);
    const tx = store.history.beginTransaction('진행 중 획');
    bufferApi.set(tx.cel('l1', 'f1'), 2, 0, BLACK);
    act(store, { type: 'frame.duplicate' });
    expect(tx.isActive()).toBe(false);
    expect(rowsOf(store, 0, 0)).toEqual(['#..']);
    expect(rowsOf(store, 0, 1)).toEqual(['#..']);
  });

  it('frame.next는 마지막 프레임에서 0으로, frame.prev는 0에서 마지막으로 간다', () => {
    const store = storeApi.create(makeDoc(2, 2, 1, 3));
    act(store, { type: 'frame.select', index: 2 });
    act(store, { type: 'frame.next' });
    expect(store.getState().activeFrame).toBe(0);
    act(store, { type: 'frame.prev' });
    expect(store.getState().activeFrame).toBe(2);
    act(store, { type: 'frame.prev' });
    expect(store.getState().activeFrame).toBe(1);
  });

  it('frame.prev·next는 프레임이 하나뿐이면 0에 머문다', () => {
    const store = storeApi.create(makeDoc(2, 2));
    expect(act(store, { type: 'frame.next' }).ok).toBe(true);
    expect(store.getState().activeFrame).toBe(0);
    expect(act(store, { type: 'frame.prev' }).ok).toBe(true);
    expect(store.getState().activeFrame).toBe(0);
  });

  it('frame.add는 활성 프레임 뒤에 같은 시간의 빈 프레임을 넣고 새 프레임을 활성으로 한다', () => {
    const doc = makeDoc(2, 1, 1, 2);
    paint(doc, 0, 0, ['##']);
    doc.frames[0].duration = 250;
    const store = storeApi.create(doc);
    expect(act(store, { type: 'frame.add' }).ok).toBe(true);
    const s = store.getState();
    expect(s.doc.frames.map((f) => f.duration)).toEqual([250, 250, 100]);
    expect(s.doc.frames.map((f) => f.id)).toEqual(['f1', 'f3', 'f2']);
    expect(s.activeFrame).toBe(1);
    expect(rowsOf(store, 0, 1)).toEqual(['..']);
  });

  it('frame.move 뒤 활성 프레임은 옮긴 프레임을 따라간다', () => {
    const store = storeApi.create(makeDoc(2, 2, 1, 3));
    expect(act(store, { type: 'frame.move', from: 0, to: 2 }).ok).toBe(true);
    const s = store.getState();
    expect(s.doc.frames.map((f) => f.id)).toEqual(['f2', 'f3', 'f1']);
    expect(s.activeFrame).toBe(2);
    act(store, { type: 'frame.select', index: 0 });
    act(store, { type: 'frame.move', from: 1, to: 0 });
    expect(store.getState().doc.frames.map((f) => f.id)).toEqual(['f3', 'f2', 'f1']);
    expect(store.getState().activeFrame).toBe(0);
  });

  it('frame.remove는 마지막 1개면 ok false이고, 앞 프레임을 지우면 활성 프레임이 같은 프레임을 계속 가리킨다', () => {
    const one = storeApi.create(makeDoc(2, 2));
    expect(act(one, { type: 'frame.remove' }).ok).toBe(false);

    const store = storeApi.create(makeDoc(2, 2, 1, 3));
    act(store, { type: 'frame.select', index: 2 });
    expect(act(store, { type: 'frame.remove', index: 0 }).ok).toBe(true);
    const s = store.getState();
    expect(s.doc.frames.map((f) => f.id)).toEqual(['f2', 'f3']);
    expect(s.doc.frames[s.activeFrame].id).toBe('f3');
    expect(act(store, { type: 'frame.remove', index: 5 }).ok).toBe(false);
  });

  it('frame.setDuration {ms:150}과 layer.setProps {props:{opacity:0.5}}는 활성 프레임·레이어에 적용되고 각각 실행 취소할 수 있다', () => {
    const store = storeApi.create(makeDoc(2, 2, 2, 2));
    act(store, { type: 'frame.select', index: 1 });
    // 활성 레이어는 맨 위 l2
    expect(act(store, { type: 'frame.setDuration', ms: 150 }).ok).toBe(true);
    expect(store.getState().doc.frames.map((f) => f.duration)).toEqual([100, 150]);
    expect(act(store, { type: 'layer.setProps', props: { opacity: 0.5 } }).ok).toBe(true);
    expect(store.getState().doc.layers.map((l) => l.opacity)).toEqual([1, 0.5]);
    expect(store.history.undoDepth()).toBe(2);

    act(store, { type: 'edit.undo' });
    expect(store.getState().doc.layers.map((l) => l.opacity)).toEqual([1, 1]);
    expect(store.getState().doc.frames.map((f) => f.duration)).toEqual([100, 150]);
    act(store, { type: 'edit.undo' });
    expect(store.getState().doc.frames.map((f) => f.duration)).toEqual([100, 100]);
  });
});

// ─────────────────────────────────────────────────────────────
// 5. 팔레트·색
// ─────────────────────────────────────────────────────────────

describe('팔레트·색 액션', () => {
  const DEFAULT_HEX = DEFAULT_PALETTE.map((c) => colorApi.toHex(c));

  it('palette.add에 이미 있는 색을 주면 팔레트 길이가 그대로이고 ok true와 message가 있다. 새 색은 끝에 붙고 edit.undo로 빠진다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    const dup = act(store, { type: 'palette.add', color: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 } });
    expect(dup.ok).toBe(true);
    expect(dup.message).toBe('이미 팔레트에 있는 색입니다');
    expect(store.getState().doc.palette.length).toBe(15);
    expect(store.history.undoDepth()).toBe(0);
    // 패널이 결과 문구를 보이지 않으므로 상태 표시줄 알림으로도 알린다
    expect(store.getState().notice?.text).toBe('이미 팔레트에 있는 색입니다');

    expect(act(store, { type: 'palette.add', color: { r: 0x12, g: 0x34, b: 0x56, a: 255 } })).toEqual({ ok: true });
    expect(paletteHex(store)).toEqual([...DEFAULT_HEX, '#123456']);
    act(store, { type: 'edit.undo' });
    expect(paletteHex(store)).toEqual(DEFAULT_HEX);
  });

  it('palette.move {from:0,to:2}와 palette.set은 각각 실행 취소 한 단계다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'palette.move', from: 0, to: 2 }).ok).toBe(true);
    expect(paletteHex(store).slice(0, 4)).toEqual(['#181828', '#282838', '#080808', '#f8f8f8']);
    expect(paletteHex(store).slice(3)).toEqual(DEFAULT_HEX.slice(3));
    expect(store.history.undoDepth()).toBe(1);

    expect(act(store, { type: 'palette.set', colors: [CYAN, MAGENTA] }).ok).toBe(true);
    expect(paletteHex(store)).toEqual(['#08f8f8', '#c808f8']);
    expect(store.history.undoDepth()).toBe(2);

    act(store, { type: 'edit.undo' });
    expect(paletteHex(store).slice(0, 3)).toEqual(['#181828', '#282838', '#080808']);
    act(store, { type: 'edit.undo' });
    expect(paletteHex(store)).toEqual(DEFAULT_HEX);
  });

  it('palette.remove·update는 각각 실행 취소 한 단계이고, 범위 밖 인덱스와 잘못된 색은 ok false다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'palette.remove', index: 0 }).ok).toBe(true);
    expect(paletteHex(store)).toEqual(DEFAULT_HEX.slice(1));
    expect(act(store, { type: 'palette.update', index: 0, color: MAGENTA }).ok).toBe(true);
    expect(paletteHex(store)[0]).toBe('#c808f8');
    expect(store.history.undoDepth()).toBe(2);
    act(store, { type: 'edit.undo' });
    act(store, { type: 'edit.undo' });
    expect(paletteHex(store)).toEqual(DEFAULT_HEX);

    expect(act(store, { type: 'palette.remove', index: 15 }).ok).toBe(false);
    expect(act(store, { type: 'palette.move', from: -1, to: 0 }).ok).toBe(false);
    expect(act(store, { type: 'palette.update', index: 0, color: { r: 300, g: 0, b: 0, a: 255 } }).ok).toBe(false);
    expect(act(store, { type: 'palette.set', colors: [{ r: 0, g: 0, b: 0.5, a: 255 }] }).ok).toBe(false);
    expect(paletteHex(store)).toEqual(DEFAULT_HEX);
  });

  it('color.swap은 primary와 secondary를 맞바꾼다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    act(store, { type: 'color.setPrimary', color: CYAN });
    act(store, { type: 'color.setSecondary', color: MAGENTA });
    expect(act(store, { type: 'color.swap' }).ok).toBe(true);
    expect(store.getState().primary).toEqual(MAGENTA);
    expect(store.getState().secondary).toEqual(CYAN);
    expect(act(store, { type: 'color.setPrimary', color: { r: 0, g: 0, b: 0, a: 256 } }).ok).toBe(false);
    expect(store.getState().primary).toEqual(MAGENTA);
  });
});

// ─────────────────────────────────────────────────────────────
// 6. 선택 영역
// ─────────────────────────────────────────────────────────────

describe('선택 영역 액션', () => {
  it('selection.delete는 활성 셀의 선택 영역만 투명으로 만들고 undo 한 번으로 돌아온다. 선택 영역이 없으면 ok false다', () => {
    const doc = makeDoc(4, 3, 2, 2);
    for (let l = 0; l < 2; l++) for (let f = 0; f < 2; f++) paint(doc, l, f, ['####', '####', '####']);
    const store = storeApi.create(doc);
    // 활성: 맨 위 레이어(인덱스 1), 프레임 0
    expect(act(store, { type: 'selection.delete' }).ok).toBe(false);
    expect(store.history.undoDepth()).toBe(0);

    const before = allCelRows(store);
    act(store, { type: 'selection.set', rect: { x: 1, y: 0, w: 2, h: 2 } });
    expect(act(store, { type: 'selection.delete' }).ok).toBe(true);
    expect(rowsOf(store, 1, 0)).toEqual(['#..#', '#..#', '####']);
    expect(rowsOf(store, 0, 0)).toEqual(['####', '####', '####']);
    expect(rowsOf(store, 1, 1)).toEqual(['####', '####', '####']);
    expect(rowsOf(store, 0, 1)).toEqual(['####', '####', '####']);
    expect(store.history.undoDepth()).toBe(1);

    act(store, { type: 'edit.undo' });
    expect(allCelRows(store)).toEqual(before);
  });

  it('selection.delete가 이미 투명한 영역이면 기록하지 않고 ok true다', () => {
    const store = storeApi.create(makeDoc(3, 3));
    act(store, { type: 'selection.selectAll' });
    const r = act(store, { type: 'selection.delete' });
    expect(r).toEqual({ ok: true, message: '바뀐 화소가 없습니다' });
    expect(store.history.undoDepth()).toBe(0);
  });

  it('selection.set은 문서 안으로 자르고, 겹치지 않으면 null이다. selectAll·clear', () => {
    const store = storeApi.create(makeDoc(4, 4));
    act(store, { type: 'selection.set', rect: { x: 2, y: -1, w: 5, h: 3 } });
    expect(store.getState().selection).toEqual({ x: 2, y: 0, w: 2, h: 2 });
    act(store, { type: 'selection.set', rect: { x: 4, y: 0, w: 2, h: 2 } });
    expect(store.getState().selection).toBeNull();
    act(store, { type: 'selection.selectAll' });
    expect(store.getState().selection).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    act(store, { type: 'selection.clear' });
    expect(store.getState().selection).toBeNull();
    expect(act(store, { type: 'selection.set', rect: { x: 0.5, y: 0, w: 1, h: 1 } }).ok).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────
// 7. 외곽선·색 교체
// ─────────────────────────────────────────────────────────────

describe('외곽선 액션', () => {
  const SILHOUETTE = [
    '.........',
    '.........',
    '...##....',
    '...###...',
    '....#....',
    '.........',
    '.........',
  ];

  it('실루엣에 outline.apply(scope cel, outside, 4, #080808) 뒤 outline.apply(같은 설정, #08f8f8)를 실행하면 결과가 ASCII 기대 격자와 같고 각각 실행 취소 한 단계다', () => {
    const doc = makeDoc(9, 7);
    paint(doc, 0, 0, SILHOUETTE);
    const store = storeApi.create(doc);
    const r1 = act(store, {
      type: 'outline.apply',
      scope: 'cel',
      options: { placement: 'outside', neighbors: 4, color: BLACK },
    });
    expect(r1.ok).toBe(true);
    const afterBlack = [
      '.........',
      '...kk....',
      '..k##k...',
      '..k###k..',
      '...k#k...',
      '....k....',
      '.........',
    ];
    expect(rowsOf(store, 0, 0)).toEqual(afterBlack);
    expect(store.history.undoDepth()).toBe(1);

    act(store, { type: 'outline.apply', scope: 'cel', options: { placement: 'outside', neighbors: 4, color: CYAN } });
    expect(rowsOf(store, 0, 0)).toEqual([
      '...cc....',
      '..ckkc...',
      '.ck##kc..',
      '.ck###kc.',
      '..ck#kc..',
      '...ckc...',
      '....c....',
    ]);
    expect(store.history.undoDepth()).toBe(2);
    // 잘린 화소가 없으므로 경고가 아니다
    expect(store.getState().notice?.level).toBe('info');

    act(store, { type: 'edit.undo' });
    expect(rowsOf(store, 0, 0)).toEqual(afterBlack);
    act(store, { type: 'edit.undo' });
    expect(rowsOf(store, 0, 0)).toEqual(SILHOUETTE);
  });

  it("프레임 3개에서 outline.apply scope 'layer'는 세 프레임 셀을 모두 바꾸고 undo 한 번으로 셋 다 돌아온다", () => {
    const doc = makeDoc(5, 3, 2, 3);
    // 활성 레이어는 맨 위(인덱스 1). 아래 레이어(인덱스 0)는 범위 밖이라 그대로여야 한다
    paint(doc, 1, 0, ['.....', '..#..', '.....']);
    paint(doc, 1, 1, ['.....', '.#...', '.....']);
    paint(doc, 1, 2, ['.....', '..##.', '.....']);
    for (let f = 0; f < 3; f++) paint(doc, 0, f, ['#....', '.....', '.....']);
    const store = storeApi.create(doc);
    const before = allCelRows(store);

    expect(act(store, { type: 'outline.apply', scope: 'layer', options: { color: BLACK } }).ok).toBe(true);
    expect(rowsOf(store, 1, 0)).toEqual(['..k..', '.k#k.', '..k..']);
    expect(rowsOf(store, 1, 1)).toEqual(['.k...', 'k#k..', '.k...']);
    expect(rowsOf(store, 1, 2)).toEqual(['..kk.', '.k##k', '..kk.']);
    for (let f = 0; f < 3; f++) expect(rowsOf(store, 0, f)).toEqual(['#....', '.....', '.....']);
    expect(store.history.undoDepth()).toBe(1);

    act(store, { type: 'edit.undo' });
    expect(allCelRows(store)).toEqual(before);
  });

  it("실루엣이 캔버스 가장자리에 닿아 clipped가 생기면 notice.level이 'warn'이고 text에 잘린 화소 수가 들어간다", () => {
    const doc = makeDoc(3, 3);
    paint(doc, 0, 0, ['#..', '#..', '...']);
    const store = storeApi.create(doc);
    const r = act(store, { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: BLACK } });
    expect(r.ok).toBe(true);
    expect(rowsOf(store, 0, 0)).toEqual(['#k.', '#k.', 'k..']);
    // 잘린 위치: 왼쪽 (-1,0)·(-1,1), 위쪽 (0,-1) = 3
    const notice = store.getState().notice;
    expect(notice?.level).toBe('warn');
    expect(notice?.text).toBe('외곽선 3화소가 캔버스 밖으로 잘렸습니다');
  });

  it('1×1 문서의 불투명 화소에 바깥쪽 외곽선을 적용하면 칠할 곳이 없어 기록이 없고, 잘린 4곳을 경고한다', () => {
    const doc = makeDoc(1, 1);
    paint(doc, 0, 0, ['#']);
    const store = storeApi.create(doc);
    const r = act(store, { type: 'outline.apply' });
    expect(r).toEqual({ ok: true, message: '바뀐 화소가 없습니다' });
    expect(store.history.undoDepth()).toBe(0);
    expect(store.getState().notice?.level).toBe('warn');
    expect(store.getState().notice?.text).toBe('외곽선 4화소가 캔버스 밖으로 잘렸습니다');
  });

  it("빈 셀에 외곽선을 적용하면 ok true와 '바뀐 화소가 없습니다'이고 기록이 남지 않는다", () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'outline.apply' })).toEqual({ ok: true, message: '바뀐 화소가 없습니다' });
    expect(store.history.undoDepth()).toBe(0);
  });

  it('선택 영역이 있으면 그 안에서만 판정하고 칠한다', () => {
    const doc = makeDoc(5, 3);
    paint(doc, 0, 0, ['.....', '.#.#.', '.....']);
    const store = storeApi.create(doc);
    act(store, { type: 'selection.set', rect: { x: 0, y: 0, w: 3, h: 3 } });
    act(store, { type: 'outline.apply', options: { color: BLACK } });
    expect(rowsOf(store, 0, 0)).toEqual(['.k...', 'k#k#.', '.k...']);
  });

  it('options·scope를 생략하면 effects 설정을 쓴다(안쪽 외곽선, 8이웃)', () => {
    const doc = makeDoc(4, 4);
    paint(doc, 0, 0, ['....', '.##.', '.##.', '....']);
    const store = storeApi.create(doc);
    act(store, {
      type: 'effects.set',
      patch: { outline: { placement: 'inside', neighbors: 8, color: CYAN } },
    });
    act(store, { type: 'outline.apply' });
    expect(rowsOf(store, 0, 0)).toEqual(['....', '.cc.', '.cc.', '....']);
  });

  it('잘못된 외곽선 설정·범위는 ok false이고 문서를 바꾸지 않는다', () => {
    const doc = makeDoc(3, 3);
    paint(doc, 0, 0, ['...', '.#.', '...']);
    const store = storeApi.create(doc);
    const bad: CoreAction = JSON.parse('{"type":"outline.apply","options":{"neighbors":6}}');
    expect(act(store, bad).ok).toBe(false);
    const badScope: CoreAction = JSON.parse('{"type":"outline.apply","scope":"sheet"}');
    expect(act(store, badScope).ok).toBe(false);
    expect(rowsOf(store, 0, 0)).toEqual(['...', '.#.', '...']);
    expect(store.history.undoDepth()).toBe(0);
  });
});

describe('색 교체 액션', () => {
  it("colorReplace.apply(#08f8f8→#c808f8, scope 'all')는 모든 레이어·프레임의 #08f8f8 화소를 바꾸고 다른 색 화소 수는 그대로이며 undo 한 번으로 돌아온다. from과 to가 같으면 ok false다", () => {
    const doc = makeDoc(3, 2, 2, 2);
    paint(doc, 0, 0, ['cc#', 'k..']);
    paint(doc, 0, 1, ['c..', '..c']);
    paint(doc, 1, 0, ['kcc', 'c..']);
    paint(doc, 1, 1, ['...', '#k.']);
    const store = storeApi.create(doc);
    const before = allCelRows(store);
    const beforeTally = tally(before);

    const r = act(store, { type: 'colorReplace.apply', from: CYAN, to: MAGENTA, scope: 'all' });
    expect(r.ok).toBe(true);
    expect(rowsOf(store, 0, 0)).toEqual(['mm#', 'k..']);
    expect(rowsOf(store, 0, 1)).toEqual(['m..', '..m']);
    expect(rowsOf(store, 1, 0)).toEqual(['kmm', 'm..']);
    expect(rowsOf(store, 1, 1)).toEqual(['...', '#k.']);
    const afterTally = tally(allCelRows(store));
    expect(afterTally.c).toBeUndefined();
    expect(afterTally.m).toBe(7);
    expect(afterTally['#']).toBe(beforeTally['#']);
    expect(afterTally.k).toBe(beforeTally.k);
    expect(afterTally['.']).toBe(beforeTally['.']);
    expect(store.history.undoDepth()).toBe(1);

    act(store, { type: 'edit.undo' });
    expect(allCelRows(store)).toEqual(before);

    const same = act(store, { type: 'colorReplace.apply', from: CYAN, to: CYAN, scope: 'all' });
    expect(same.ok).toBe(false);
    expect(allCelRows(store)).toEqual(before);
    expect(store.history.undoDepth()).toBe(0);
  });

  it('바꿀 색이 없으면 ok true와 바뀐 화소가 없다는 message이고 기록하지 않는다', () => {
    const store = storeApi.create(makeDoc(2, 2));
    const r = act(store, { type: 'colorReplace.apply', from: CYAN, to: MAGENTA });
    expect(r).toEqual({ ok: true, message: '바뀐 화소가 없습니다' });
    expect(store.history.undoDepth()).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────
// 8. 보기
// ─────────────────────────────────────────────────────────────

describe('보기 액션', () => {
  it('view.zoomIn은 zoom 8·pan (10,-6)을 zoom 12·pan (15,-9)로 바꾸고 zoom 64에서는 그대로 둔다. view.zoomOut은 zoom 1에서 그대로 둔다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    store.set({ view: { ...DEFAULT_VIEW, zoom: 8, panX: 10, panY: -6 } });
    expect(act(store, { type: 'view.zoomIn' }).ok).toBe(true);
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 12, panX: 15, panY: -9 });

    store.set({ view: { ...DEFAULT_VIEW, zoom: 64, panX: 7, panY: 3 } });
    expect(act(store, { type: 'view.zoomIn' }).ok).toBe(true);
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 64, panX: 7, panY: 3 });

    store.set({ view: { ...DEFAULT_VIEW, zoom: 1, panX: 2, panY: 2 } });
    expect(act(store, { type: 'view.zoomOut' }).ok).toBe(true);
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 1, panX: 2, panY: 2 });
  });

  it('view.zoomOut은 이전 단계로 바꾸고 pan을 round(pan×z′/z)로 바꾼다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    store.set({ view: { ...DEFAULT_VIEW, zoom: 12, panX: 15, panY: -9 } });
    act(store, { type: 'view.zoomOut' });
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 8, panX: 10, panY: -6 });
    // 3 → 2: 5×2/3 = 3.33 → 3, -1×2/3 = -0.67 → -1
    store.set({ view: { ...DEFAULT_VIEW, zoom: 3, panX: 5, panY: -1 } });
    act(store, { type: 'view.zoomOut' });
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 2, panX: 3, panY: -1 });
  });

  it('view.set의 zoom이 ZOOM_LEVELS 값이 아니면 ok false이고 보기가 그대로다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'view.set', patch: { zoom: 5 } }).ok).toBe(false);
    expect(store.getState().view).toEqual(DEFAULT_VIEW);
    expect(act(store, { type: 'view.set', patch: { zoom: 16, panX: 4, panY: -2 } }).ok).toBe(true);
    expect(store.getState().view).toEqual({ ...DEFAULT_VIEW, zoom: 16, panX: 4, panY: -2 });
    act(store, { type: 'view.toggleGrid' });
    expect(store.getState().view.showGrid).toBe(!DEFAULT_VIEW.showGrid);
  });
});

// ─────────────────────────────────────────────────────────────
// 9. 문서·실행 취소
// ─────────────────────────────────────────────────────────────

describe('문서 액션', () => {
  it('document.new {width:16,height:16}은 문서를 16×16으로 바꾸고 undoDepth 0, dirty false다. width 0이면 ok false이고 문서가 그대로다', () => {
    const store = storeApi.create(makeDoc(32, 32));
    act(store, { type: 'layer.add' });
    expect(store.history.undoDepth()).toBe(1);
    expect(store.getState().dirty).toBe(true);

    expect(act(store, { type: 'document.new', options: { width: 16, height: 16 } }).ok).toBe(true);
    const s = store.getState();
    expect([s.doc.width, s.doc.height]).toEqual([16, 16]);
    expect(store.history.undoDepth()).toBe(0);
    expect(s.dirty).toBe(false);

    const docBefore = store.getState().doc;
    const bad = act(store, { type: 'document.new', options: { width: 0, height: 16 } });
    expect(bad.ok).toBe(false);
    expect(bad.message).toBeTruthy();
    expect(store.getState().doc).toBe(docBefore);
    expect([store.getState().doc.width, store.getState().doc.height]).toEqual([16, 16]);
  });

  it('document.replace는 validate가 []일 때만 교체한다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    const broken = documentApi.create({ width: 8, height: 8 });
    broken.frames.push({ id: 'f2', duration: 100 });
    const docBefore = store.getState().doc;
    expect(act(store, { type: 'document.replace', doc: broken }).ok).toBe(false);
    expect(store.getState().doc).toBe(docBefore);

    const good = documentApi.create({ width: 8, height: 8 });
    expect(act(store, { type: 'document.replace', doc: good }).ok).toBe(true);
    expect(store.getState().doc).toBe(good);
  });

  it('document.rename은 실행 취소할 수 있고 빈 이름은 ok false다', () => {
    const store = storeApi.create(makeDoc(4, 4));
    expect(act(store, { type: 'document.rename', name: '  runner  ' }).ok).toBe(true);
    expect(store.getState().doc.name).toBe('runner');
    expect(act(store, { type: 'document.rename', name: '   ' }).ok).toBe(false);
    act(store, { type: 'edit.undo' });
    expect(store.getState().doc.name).toBe('sprite');
  });
});

describe('실행 취소 액션', () => {
  it('기록이 없을 때 edit.undo는 ok false다. 활성 트랜잭션이 있을 때 edit.undo를 실행하면 그 트랜잭션의 셀이 시작 전으로 돌아간다', () => {
    const store = storeApi.create(makeDoc(3, 1));
    expect(act(store, { type: 'edit.undo' }).ok).toBe(false);
    expect(act(store, { type: 'edit.redo' }).ok).toBe(false);

    // 기록 없이 진행 중인 획만 있는 경우: 획은 취소되고, 되돌릴 기록이 없으므로 ok false
    const tx1 = store.history.beginTransaction('획');
    bufferApi.set(tx1.cel('l1', 'f1'), 1, 0, BODY);
    expect(rowsOf(store, 0, 0)).toEqual(['.#.']);
    expect(act(store, { type: 'edit.undo' }).ok).toBe(false);
    expect(tx1.isActive()).toBe(false);
    expect(rowsOf(store, 0, 0)).toEqual(['...']);

    // 확정된 획 하나 + 진행 중인 획: 진행 중인 획이 취소되고 확정된 획도 되돌아간다
    strokePixel(store, 0, 0, BODY);
    const tx2 = store.history.beginTransaction('획');
    bufferApi.set(tx2.cel('l1', 'f1'), 2, 0, BLACK);
    expect(rowsOf(store, 0, 0)).toEqual(['#.k']);
    expect(act(store, { type: 'edit.undo' }).ok).toBe(true);
    expect(tx2.isActive()).toBe(false);
    expect(rowsOf(store, 0, 0)).toEqual(['...']);

    expect(act(store, { type: 'edit.redo' }).ok).toBe(true);
    expect(rowsOf(store, 0, 0)).toEqual(['#..']);
  });

  it('진행 중인 획을 취소하면 렌더러가 다시 그리도록 live 알림을 보낸다', () => {
    const store = storeApi.create(makeDoc(2, 1));
    const lives: boolean[] = [];
    store.subscribe((c) => {
      if (c.live) lives.push(true);
    });
    const tx = store.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, BODY);
    act(store, { type: 'edit.undo' });
    expect(lives.length).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────
// 10. 도구·설정·알림
// ─────────────────────────────────────────────────────────────

describe('도구·설정 액션', () => {
  it('tool.select는 활성 트랜잭션을 cancel한다', () => {
    const store = storeApi.create(makeDoc(2, 1));
    const tx = store.history.beginTransaction('획');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 0, BODY);
    expect(act(store, { type: 'tool.select', tool: 'eraser' }).ok).toBe(true);
    expect(tx.isActive()).toBe(false);
    expect(store.history.activeTransaction()).toBeNull();
    expect(rowsOf(store, 0, 0)).toEqual(['..']);
    expect(store.getState().tool).toBe('eraser');
    expect(store.history.undoDepth()).toBe(0);
  });

  it('toolOptions.set은 준 값만 바꾸고 잘못된 값은 ok false다', () => {
    const store = storeApi.create(makeDoc(2, 2));
    expect(act(store, { type: 'toolOptions.set', patch: { brushSize: 3, symmetry: true } }).ok).toBe(true);
    const o = store.getState().toolOptions;
    expect([o.brushSize, o.symmetry, o.pixelPerfect, o.fillMode]).toEqual([3, true, true, 'contiguous']);
    const bad: CoreAction = JSON.parse('{"type":"toolOptions.set","patch":{"brushSize":5}}');
    expect(act(store, bad).ok).toBe(false);
    expect(store.getState().toolOptions.brushSize).toBe(3);
  });

  it('onion·preview·effects·hover 설정', () => {
    const store = storeApi.create(makeDoc(4, 4));
    act(store, { type: 'onion.toggle' });
    expect(store.getState().onion.enabled).toBe(true);
    act(store, { type: 'onion.set', patch: { before: 5, after: 0, opacity: 0.5 } });
    expect(store.getState().onion).toEqual({ enabled: true, before: 3, after: 0, opacity: 0.5 });

    act(store, { type: 'preview.togglePlay' });
    expect(store.getState().preview.playing).toBe(true);
    act(store, { type: 'preview.set', patch: { background: { kind: 'color', color: { r: 8, g: 24, b: 24, a: 255 } } } });
    expect(store.getState().preview.background).toEqual({ kind: 'color', color: { r: 8, g: 24, b: 24, a: 255 } });
    const badScale: CoreAction = JSON.parse('{"type":"preview.set","patch":{"scale":3}}');
    expect(act(store, badScale).ok).toBe(false);

    act(store, { type: 'effects.set', patch: { scope: 'frame' } });
    expect(store.getState().effects.scope).toBe('frame');

    act(store, { type: 'hover.set', point: { x: 2, y: 9 } });
    expect(store.getState().hover).toEqual({ x: 2, y: 9 });
    act(store, { type: 'hover.set', point: null });
    expect(store.getState().hover).toBeNull();
  });

  it('notice.show를 두 번 하면 seq가 1 늘고, notice.clear 뒤 notice는 null이다', () => {
    const store = storeApi.create(makeDoc(2, 2));
    act(store, { type: 'notice.show', level: 'info', text: '저장했습니다' });
    const first = store.getState().notice;
    expect(first).toEqual({ level: 'info', text: '저장했습니다', seq: 1 });
    act(store, { type: 'notice.show', level: 'info', text: '저장했습니다' });
    const second = store.getState().notice;
    expect(second?.seq).toBe(2);
    expect(second?.text).toBe('저장했습니다');

    expect(act(store, { type: 'notice.clear' }).ok).toBe(true);
    expect(store.getState().notice).toBeNull();
  });
});
