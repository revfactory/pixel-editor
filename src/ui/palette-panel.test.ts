import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { colorApi } from '../core/color';
import { commandsApi } from '../core/commands';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import type { ActionResult, EditorStore, RGBA, StoreChange } from '../core/types';
import { colorPanelNeedsUpdate, cssColor, HEX_INPUT_ERROR, hexCommit, whenDone } from './color-panel';
import {
  indexOfColor,
  nextSelection,
  paletteEditAction,
  samePalette,
  shouldRebuildSwatches,
  swatchAction,
  swatchMarks,
} from './palette-panel';
import type { PaletteEditOp, SelectionOp } from './palette-panel';
import { UI_CLASSES, UI_THEME_VARS } from './types';

// 기대값에 쓰는 색은 값을 직접 적는다
const K: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
const C: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const W: RGBA = { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 }; // #f8f8f8
const M: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }; // #c808f8
const Y: RGBA = { r: 0xf8, g: 0xd8, b: 0x08, a: 255 }; // #f8d808

const SELECTION_OPS: readonly SelectionOp[] = ['remove', 'moveLeft', 'moveRight', 'clamp'];

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what}이(가) 없습니다.`);
  return value;
}

function hexList(palette: readonly RGBA[]): string[] {
  return palette.map((c) => colorApi.toHex(c));
}

/** 팔레트 3색(K, C, W) 문서로 저장소를 만들고 알림을 모은다 */
function paletteStore(): { store: EditorStore; changes: StoreChange[] } {
  const doc = documentApi.create({ width: 2, height: 2, palette: [K, C, W] });
  const store = storeApi.create(doc);
  const changes: StoreChange[] = [];
  store.subscribe((c) => changes.push(c));
  return { store, changes };
}

function lastChange(changes: readonly StoreChange[]): StoreChange {
  return must(changes[changes.length - 1], '저장소 알림');
}

function readUiFile(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), 'utf8');
}

describe('nextSelection', () => {
  it('nextSelection은 길이 5에서 4번을 지우면 3, 0번을 왼쪽으로 옮기면 0을 그대로, 길이 0이면 -1을 돌려준다', () => {
    expect(nextSelection(5, 4, 'remove')).toBe(3);
    expect(nextSelection(5, 0, 'moveLeft')).toBe(0);
    for (const op of SELECTION_OPS) {
      expect(nextSelection(0, 0, op)).toBe(-1);
      expect(nextSelection(0, -1, op)).toBe(-1);
      expect(nextSelection(0, 3, op)).toBe(-1);
    }
  });

  it('가운데 견본을 지우면 같은 인덱스(다음 색)를 고르고, 하나뿐인 견본을 지우면 -1이다', () => {
    expect(nextSelection(5, 2, 'remove')).toBe(2);
    expect(nextSelection(5, 0, 'remove')).toBe(0);
    expect(nextSelection(1, 0, 'remove')).toBe(-1);
    expect(nextSelection(2, 1, 'remove')).toBe(0);
  });

  it('옮기면 옮긴 색을 따라가고, 이미 끝이면 그대로다', () => {
    expect(nextSelection(5, 3, 'moveLeft')).toBe(2);
    expect(nextSelection(5, 1, 'moveRight')).toBe(2);
    expect(nextSelection(5, 4, 'moveRight')).toBe(4);
    expect(nextSelection(1, 0, 'moveLeft')).toBe(0);
    expect(nextSelection(1, 0, 'moveRight')).toBe(0);
  });

  it('고른 견본이 없으면(-1) 어떤 작업 뒤에도 -1이고, clamp는 범위를 넘은 인덱스를 마지막 인덱스로 맞춘다', () => {
    for (const op of SELECTION_OPS) expect(nextSelection(5, -1, op)).toBe(-1);
    expect(nextSelection(3, 7, 'clamp')).toBe(2);
    expect(nextSelection(3, 1, 'clamp')).toBe(1);
    expect(nextSelection(3, 2.5, 'clamp')).toBe(-1);
  });
});

describe('(브라우저) 주 색 hex 입력칸 확정 — 화면 없이 확인할 수 있는 판정', () => {
  it("주 색 hex 입력칸에 '#08F8F8'을 넣고 Enter를 누르면 primary가 #08f8f8이 된다(보내는 액션)", () => {
    const result = hexCommit('primary', '#08F8F8', K);
    expect(result.kind).toBe('dispatch');
    if (result.kind !== 'dispatch') return;
    expect(result.action).toEqual({ type: 'color.setPrimary', color: { r: 8, g: 248, b: 248, a: 255 } });
    expect(colorApi.toHex(result.color)).toBe('#08f8f8');
  });

  it("'zz'를 넣으면 오류 판정이고 액션이 없어 primary가 바뀌지 않는다", () => {
    const { store } = paletteStore();
    const before = store.getState().primary;
    const result = hexCommit('primary', 'zz', before);
    expect(result).toEqual({ kind: 'invalid', message: HEX_INPUT_ERROR });
    expect(store.getState().primary).toBe(before);
    expect(colorApi.toHex(store.getState().primary)).toBe('#080808');
  });

  it('#RGB, #RRGGBBAA, 앞뒤 공백, 보조 색 입력칸도 받고 # 없는 값은 오류다', () => {
    expect(hexCommit('primary', '  #0F8 ', K)).toEqual({
      kind: 'dispatch',
      color: { r: 0x00, g: 0xff, b: 0x88, a: 255 },
      action: { type: 'color.setPrimary', color: { r: 0x00, g: 0xff, b: 0x88, a: 255 } },
    });
    expect(hexCommit('secondary', '#C808F880', W)).toEqual({
      kind: 'dispatch',
      color: { r: 0xc8, g: 0x08, b: 0xf8, a: 0x80 },
      action: { type: 'color.setSecondary', color: { r: 0xc8, g: 0x08, b: 0xf8, a: 0x80 } },
    });
    expect(hexCommit('primary', '08f8f8', K).kind).toBe('invalid');
    expect(hexCommit('primary', '', K).kind).toBe('invalid');
    expect(hexCommit('primary', '#12345', K).kind).toBe('invalid');
  });

  it('지금 색과 같은 값이면 dispatch하지 않는다', () => {
    expect(hexCommit('primary', '#08F8F8', C)).toEqual({ kind: 'unchanged', color: { r: 8, g: 248, b: 248, a: 255 } });
  });
});

describe('(브라우저) 견본 왼쪽 클릭은 primary, 오른쪽 클릭은 secondary를 그 색으로 바꾼다 — 보내는 액션', () => {
  it('견본 왼쪽 클릭은 primary, 오른쪽 클릭은 secondary를 그 색으로 바꾼다', () => {
    const palette = [K, C, W];
    expect(swatchAction(palette, 1, 'primary')).toEqual({ type: 'color.setPrimary', color: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 } });
    expect(swatchAction(palette, 2, 'secondary')).toEqual({ type: 'color.setSecondary', color: { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 } });
  });

  it('액션의 색은 팔레트 색 객체의 사본이다', () => {
    const palette = [K, C, W];
    const action = must(swatchAction(palette, 0, 'primary'), '액션');
    expect(action.type).toBe('color.setPrimary');
    if (action.type !== 'color.setPrimary') return;
    expect(action.color).not.toBe(K);
  });

  it('범위 밖 인덱스와 빈 팔레트에서는 액션을 만들지 않는다', () => {
    expect(swatchAction([K, C, W], 3, 'primary')).toBeNull();
    expect(swatchAction([K, C, W], -1, 'secondary')).toBeNull();
    expect(swatchAction([], 0, 'primary')).toBeNull();
  });
});

describe('주 색과 같은 견본과 선택 인덱스 견본을 서로 다른 표시로 구분한다', () => {
  it('선택·주 색·보조 색 표시가 각자 다른 견본에 붙는다', () => {
    expect(swatchMarks([K, C, W], C, W, 0)).toEqual([
      { selected: true, primary: false, secondary: false },
      { selected: false, primary: true, secondary: false },
      { selected: false, primary: false, secondary: true },
    ]);
  });

  it('같은 견본이 선택이면서 주 색이면 두 표시가 함께 붙는다', () => {
    expect(swatchMarks([K, C], K, W, 0)).toEqual([
      { selected: true, primary: true, secondary: false },
      { selected: false, primary: false, secondary: false },
    ]);
  });

  it('색 비교는 RGBA 네 값이 모두 같을 때만 같다(알파만 다른 색은 다른 색)', () => {
    const translucentC: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 254 };
    expect(swatchMarks([C], translucentC, W, -1)).toEqual([{ selected: false, primary: false, secondary: false }]);
    expect(indexOfColor([K, C, W], translucentC)).toBe(-1);
    expect(indexOfColor([K, C, W], { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 })).toBe(2);
  });
});

describe('(브라우저) 추가·삭제·←·→ 버튼이 팔레트를 바꾸고 실행 취소로 되돌릴 수 있다 — 화면 없이 확인할 수 있는 부분', () => {
  it('추가·삭제·←·→ 버튼이 보내는 액션', () => {
    expect(paletteEditAction('add', 3, -1, M)).toEqual({ type: 'palette.add', color: { r: 0xc8, g: 0x08, b: 0xf8, a: 255 } });
    expect(paletteEditAction('remove', 3, 1, M)).toEqual({ type: 'palette.remove', index: 1 });
    expect(paletteEditAction('moveLeft', 3, 2, M)).toEqual({ type: 'palette.move', from: 2, to: 1 });
    expect(paletteEditAction('moveRight', 3, 0, M)).toEqual({ type: 'palette.move', from: 0, to: 1 });
  });

  it('고른 견본이 없거나 이미 끝이면 삭제·←·→가 액션을 만들지 않는다(버튼 비활성)', () => {
    expect(paletteEditAction('remove', 3, -1, M)).toBeNull();
    expect(paletteEditAction('moveLeft', 3, -1, M)).toBeNull();
    expect(paletteEditAction('moveRight', 3, -1, M)).toBeNull();
    expect(paletteEditAction('moveLeft', 3, 0, M)).toBeNull();
    expect(paletteEditAction('moveRight', 3, 2, M)).toBeNull();
    expect(paletteEditAction('remove', 3, 3, M)).toBeNull();
    // 빈 팔레트에서는 추가만 할 수 있다
    expect(paletteEditAction('add', 0, -1, M)).toEqual({ type: 'palette.add', color: { r: 0xc8, g: 0x08, b: 0xf8, a: 255 } });
    expect(paletteEditAction('remove', 0, 0, M)).toBeNull();
  });

  // 액션 처리(actions.ts)는 같은 웨이브라 쓰지 않고, 계약상 팔레트 액션이 쓰는 명령(commandsApi.setPalette)에
  // 결과 팔레트를 직접 적어 실행한다. 패널이 받는 알림과 선택 인덱스 계산을 확인한다
  const cases: ReadonlyArray<{
    readonly op: PaletteEditOp;
    readonly selected: number;
    readonly after: readonly RGBA[];
    readonly afterHex: readonly string[];
    readonly nextSelected: number;
    /** 실행 취소로 3색 팔레트에 돌아온 뒤 선택 인덱스 */
    readonly undoSelected: number;
  }> = [
    { op: 'add', selected: -1, after: [K, C, W, M], afterHex: ['#080808', '#08f8f8', '#f8f8f8', '#c808f8'], nextSelected: 3, undoSelected: 2 },
    { op: 'remove', selected: 1, after: [K, W], afterHex: ['#080808', '#f8f8f8'], nextSelected: 1, undoSelected: 1 },
    { op: 'moveLeft', selected: 2, after: [K, W, C], afterHex: ['#080808', '#f8f8f8', '#08f8f8'], nextSelected: 1, undoSelected: 1 },
    { op: 'moveRight', selected: 0, after: [C, K, W], afterHex: ['#08f8f8', '#080808', '#f8f8f8'], nextSelected: 1, undoSelected: 1 },
  ];

  for (const c of cases) {
    it(`${c.op}: 팔레트가 바뀌면 견본을 다시 만들고, 실행 취소하면 작업 전 팔레트로 돌아오며 다시 만든다`, () => {
      const { store, changes } = paletteStore();
      const doc = store.getState().doc;
      expect(paletteEditAction(c.op, doc.palette.length, c.selected, M)).not.toBeNull();

      store.history.execute(must(commandsApi.setPalette(doc, c.after), '팔레트 명령'));
      expect(hexList(store.getState().doc.palette)).toEqual(c.afterHex);
      expect(shouldRebuildSwatches(lastChange(changes))).toBe(true);
      const selectedAfter =
        c.op === 'add' ? indexOfColor(store.getState().doc.palette, M) : nextSelection(3, c.selected, c.op);
      expect(selectedAfter).toBe(c.nextSelected);
      expect(samePalette([K, C, W], store.getState().doc.palette)).toBe(false);

      expect(store.history.undo()).toBe(true);
      expect(hexList(store.getState().doc.palette)).toEqual(['#080808', '#08f8f8', '#f8f8f8']);
      expect(shouldRebuildSwatches(lastChange(changes))).toBe(true);
      // 되돌린 뒤에도 선택 인덱스는 팔레트 안에 있다
      expect(nextSelection(store.getState().doc.palette.length, selectedAfter, 'clamp')).toBe(c.undoSelected);
    });
  }

  it('이미 있는 색을 추가하면 팔레트가 그대로이고(명령 없음) 패널은 그 색의 견본을 고른다', () => {
    const { store } = paletteStore();
    const doc = store.getState().doc;
    expect(commandsApi.setPalette(doc, [K, C, W])).toBeNull();
    expect(indexOfColor(doc.palette, C)).toBe(1);
  });
});

describe('(브라우저) palette.set 뒤 견본 수가 팔레트 길이와 같다 — 다시 만들기 판정과 견본 목록', () => {
  it('palette.set 뒤 견본 수가 팔레트 길이와 같다', () => {
    const { store, changes } = paletteStore();
    const doc = store.getState().doc;
    store.history.execute(must(commandsApi.setPalette(doc, [K, C, W, M, Y]), '팔레트 명령'));
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(true);
    const state = store.getState();
    expect(swatchMarks(state.doc.palette, state.primary, state.secondary, -1)).toHaveLength(5);

    store.history.execute(must(commandsApi.setPalette(state.doc, [Y]), '팔레트 명령'));
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(true);
    const one = store.getState();
    expect(swatchMarks(one.doc.palette, one.primary, one.secondary, -1)).toHaveLength(1);
  });

  it('팔레트와 관계없는 알림(화소·hover·주 색)에서는 견본을 다시 만들지 않는다', () => {
    const { store, changes } = paletteStore();
    store.set({ hover: { x: 1, y: 1 } });
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(false);
    store.set({ primary: C });
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(false);
    expect(colorPanelNeedsUpdate(lastChange(changes))).toBe(true);
    store.notifyLivePixels();
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(false);
    expect(colorPanelNeedsUpdate(lastChange(changes))).toBe(false);
    const layerCmd = commandsApi.addLayer(store.getState().doc, 1);
    store.history.execute(layerCmd);
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(false);
  });

  it('첫 호출(change=null)과 문서 교체에서는 견본을 다시 만든다', () => {
    const { store, changes } = paletteStore();
    expect(shouldRebuildSwatches(null)).toBe(true);
    expect(colorPanelNeedsUpdate(null)).toBe(true);
    store.replaceDocument(documentApi.create({ width: 1, height: 1, palette: [Y] }));
    expect(shouldRebuildSwatches(lastChange(changes))).toBe(true);
  });
});

describe('색 표시와 dispatch 결과 처리', () => {
  it('불투명 색은 rgb, 반투명 색은 rgba로 칠한다', () => {
    expect(cssColor({ r: 8, g: 248, b: 248, a: 255 })).toBe('rgb(8, 248, 248)');
    expect(cssColor({ r: 8, g: 248, b: 248, a: 128 })).toBe('rgba(8, 248, 248, 0.502)');
    expect(cssColor({ r: 0, g: 0, b: 0, a: 0 })).toBe('rgba(0, 0, 0, 0)');
  });

  it('whenDone은 바로 온 결과와 Promise 결과를 모두 넘기고, 거부된 Promise는 ok=false로 바꾼다', async () => {
    const got: ActionResult[] = [];
    whenDone({ ok: true }, (r) => got.push(r));
    expect(got).toEqual([{ ok: true }]);

    await new Promise<void>((resolve) => {
      whenDone(Promise.resolve({ ok: false, message: '취소' }), (r) => {
        got.push(r);
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      whenDone(Promise.reject(new Error('실패')), (r) => {
        got.push(r);
        resolve();
      });
    });
    expect(got).toEqual([{ ok: true }, { ok: false, message: '취소' }, { ok: false, message: '실패' }]);
  });
});

describe('palette.css', () => {
  const css = readUiFile('palette.css');
  const themeKeys = new Set<string>(Object.keys(UI_THEME_VARS));

  it("palette.css에서 var(--…)로 쓰는 이름은 모두 계약 UI_THEME_VARS의 키이고, palette.css에 '--pxe-'로 시작하는 변수 정의(이름: 값)가 없다(파일 검색으로 확인)", () => {
    const used = [...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    const unknown = used.filter((name) => !themeKeys.has(name));
    expect(unknown).toEqual([]);
    expect(css.match(/--pxe-[A-Za-z0-9_-]*\s*:/g)).toBeNull();
    // --pxe- 밖의 사용자 정의 변수도 정의하지 않는다
    expect(css.match(/(^|[\s;{])--[A-Za-z0-9_-]+\s*:/gm)).toBeNull();
  });

  it('색은 var(--pxe-…)로만 쓰고 16진수·rgb·hsl 색 값을 직접 적지 않는다', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
    expect(css.match(/\b(rgba?|hsla?)\(/g)).toBeNull();
  });

  it('공통 클래스(UI_CLASSES) 하나만으로 된 선택자를 두지 않는다(공통 모양은 shell.css가 정한다)', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...withoutComments.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
    expect(selectors.length).toBeGreaterThan(0);
    const bare = new Set(Object.values(UI_CLASSES).map((cls) => `.${cls}`));
    expect(selectors.filter((s) => bare.has(s))).toEqual([]);
  });

  it("color-panel.ts와 palette-panel.ts가 './palette.css'를 import한다", () => {
    for (const file of ['color-panel.ts', 'palette-panel.ts']) {
      expect(readUiFile(file)).toMatch(/^import '\.\/palette\.css';$/m);
    }
  });
});
