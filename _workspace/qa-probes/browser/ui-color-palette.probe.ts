// ui-color-palette 브라우저 확인(QA). 실제 Chrome DOM에 색 패널·팔레트 패널을 붙이고
// 실제 저장소(storeApi)와 실제 액션 처리(actionsApi)로 dispatch해 수용 기준의 (브라우저) 동작을 확인한다.
// ?auto=1이면 합성 이벤트 시나리오를 돌려 결과를 #out과 window.__qa에 둔다.
// 쿼리가 없으면 window.__qaApi만 열어 두고 CDP 드라이버(ui-color-palette.cdp.mjs)가 실제 입력을 보낸다.
import { actionsApi } from '../../../src/core/actions';
import { colorApi } from '../../../src/core/color';
import { documentApi } from '../../../src/core/document';
import { storeApi } from '../../../src/core/store';
import { FILE_ACTION_TYPES } from '../../../src/core/types';
import type { Action, ActionResult, CoreAction, FileAction, RGBA } from '../../../src/core/types';
import { createColorPanel } from '../../../src/ui/color-panel';
import { createPalettePanel } from '../../../src/ui/palette-panel';
import { shellApi } from '../../../src/ui/shell';
import type { Dispatch } from '../../../src/ui/types';

const K: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 };
const C: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 };
const W: RGBA = { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 };
const M: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 };
const Y: RGBA = { r: 0xf8, g: 0xd8, b: 0x08, a: 255 };
const IMPORTED: RGBA[] = [Y, M];

const app = document.getElementById('app');
if (app === null) throw new Error('no #app');
const regions = shellApi.mount(app);

const store = storeApi.create(documentApi.create({ width: 4, height: 4, palette: [K, C, W] }));
const log: string[] = [];

function isFileAction(a: Action): a is FileAction {
  return (FILE_ACTION_TYPES as readonly string[]).includes(a.type);
}

const dispatch: Dispatch = (a: Action): ActionResult | Promise<ActionResult> => {
  log.push(a.type);
  if (isFileAction(a)) {
    if (a.type === 'palette.import') {
      // 파일 처리(W4)를 대신해 비동기로 팔레트를 바꾼다
      return new Promise((resolve) => setTimeout(() => resolve(actionsApi.apply(store, { type: 'palette.set', colors: IMPORTED })), 10));
    }
    return Promise.resolve({ ok: true });
  }
  const core: CoreAction = a;
  return actionsApi.apply(store, core);
};

const ctx = { store, dispatch };
const colorPanel = createColorPanel(ctx);
const palettePanel = createPalettePanel(ctx);
regions.side.append(colorPanel.el, palettePanel.el);
colorPanel.update(store.getState(), null);
palettePanel.update(store.getState(), null);
store.subscribe((ch) => {
  colorPanel.update(store.getState(), ch);
  palettePanel.update(store.getState(), ch);
});

const hex = (c: RGBA): string => colorApi.toHex(c);
const hexes = (): string[] => store.getState().doc.palette.map(hex);
const primaryHex = (): string => hex(store.getState().primary);
const secondaryHex = (): string => hex(store.getState().secondary);
function q<T extends Element>(root: ParentNode, sel: string): T {
  const el = root.querySelector<T>(sel);
  if (el === null) throw new Error(`없음: ${sel}`);
  return el;
}
const primaryInput = q<HTMLInputElement>(colorPanel.el, '[data-action="color.setPrimary"]');
const secondaryInput = q<HTMLInputElement>(colorPanel.el, '[data-action="color.setSecondary"]');
const grid = q<HTMLElement>(palettePanel.el, '.pxe-palette-grid');
const swatches = (): HTMLButtonElement[] => [...grid.querySelectorAll<HTMLButtonElement>('[data-index]')];
const btn = (text: string): HTMLButtonElement => {
  const b = [...palettePanel.el.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.textContent === text);
  if (b === undefined) throw new Error(`버튼 없음: ${text}`);
  return b;
};
const selectedIndex = (): number => swatches().findIndex((s) => s.getAttribute('aria-pressed') === 'true');
const swatchInfo = () =>
  swatches().map((s) => ({
    index: s.getAttribute('data-index'),
    title: s.title,
    cls: s.className,
    pressed: s.getAttribute('aria-pressed'),
    active: s.classList.contains('is-active'),
    pMark: !(q<HTMLElement>(s, '.pxe-palette-mark-primary').hidden),
    sMark: !(q<HTMLElement>(s, '.pxe-palette-mark-secondary').hidden),
  }));

(window as unknown as Record<string, unknown>).__qaApi = {
  hexes, primaryHex, secondaryHex, selectedIndex, swatchInfo,
  swatchCount: () => swatches().length,
  primaryInputState: () => ({ value: primaryInput.value, invalid: primaryInput.getAttribute('aria-invalid'), cls: primaryInput.className }),
  rect: (sel: string, i = 0) => {
    const el = document.querySelectorAll(sel)[i];
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  },
  buttonRect: (text: string) => {
    const r = btn(text).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: btn(text).disabled };
  },
  undo: () => actionsApi.apply(store, { type: 'edit.undo' }),
  log,
  ctxEvents: [] as { target: string; prevented: boolean }[],
};
// 실제 오른쪽 클릭에서 contextmenu 기본 동작이 막혔는지 문서 수준에서 기록한다(패널 처리기 뒤에 실행)
document.addEventListener('contextmenu', (e) => {
  const api = (window as unknown as { __qaApi: { ctxEvents: { target: string; prevented: boolean }[] } }).__qaApi;
  api.ctxEvents.push({ target: (e.target as Element).className, prevented: e.defaultPrevented });
});

function keydown(el: HTMLElement, key: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
}
function typeInto(el: HTMLInputElement, text: string): void {
  el.focus();
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
function click(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, button: 0 }));
}
function rightClick(el: HTMLElement): boolean {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 2 }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 2 }));
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

async function auto(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  out.initial = { hexes: hexes(), swatchCount: swatches().length, primary: primaryHex(), secondary: secondaryHex(), input: primaryInput.value };

  // 기준 2: hex 입력
  typeInto(primaryInput, '#08F8F8');
  keydown(primaryInput, 'Enter');
  out.hexEnter = { primary: primaryHex(), input: primaryInput.value, invalid: primaryInput.getAttribute('aria-invalid') };
  typeInto(primaryInput, 'zz');
  keydown(primaryInput, 'Enter');
  const err = q<HTMLElement>(colorPanel.el, `#${primaryInput.getAttribute('aria-describedby') ?? ''}`);
  out.hexZz = {
    primary: primaryHex(), invalid: primaryInput.getAttribute('aria-invalid'), isInvalidClass: primaryInput.classList.contains('is-invalid'),
    errorShown: !err.hidden && err.textContent !== '', errorText: err.textContent,
  };
  primaryInput.blur();
  out.hexZzBlur = { primary: primaryHex(), invalid: primaryInput.getAttribute('aria-invalid') };
  typeInto(primaryInput, 'zz2');
  keydown(primaryInput, 'Escape');
  out.hexEsc = { primary: primaryHex(), input: primaryInput.value, invalid: primaryInput.getAttribute('aria-invalid') };
  // blur 확정
  typeInto(secondaryInput, '#c808f8');
  secondaryInput.blur();
  out.secondaryBlur = { secondary: secondaryHex(), input: secondaryInput.value };
  // 맞바꾸기 버튼
  const swap = q<HTMLButtonElement>(colorPanel.el, '[data-action="color.swap"]');
  const before = [primaryHex(), secondaryHex()];
  click(swap);
  out.swap = { title: swap.title, before, after: [primaryHex(), secondaryHex()], primaryInput: primaryInput.value };
  click(swap);

  // 기준 3: 견본 클릭
  out.swatchesBefore = swatchInfo();
  click(swatches()[2]);
  out.leftClick2 = { primary: primaryHex(), selected: selectedIndex(), info: swatchInfo() };
  const prevented = rightClick(swatches()[1]);
  out.rightClick1 = { secondary: secondaryHex(), primary: primaryHex(), contextmenuPrevented: prevented, selected: selectedIndex() };
  out.rightClickGridGap = rightClick(grid);

  // 기준 4: 편집 버튼과 실행 취소
  const results: Record<string, unknown> = {};
  // 선택 해제 상태의 버튼 비활성(문서 교체 직후)
  // add: 주 색을 M으로 두고 추가
  typeInto(primaryInput, '#c808f8');
  keydown(primaryInput, 'Enter');
  const b0 = hexes();
  click(btn('주 색 추가'));
  results.add = { before: b0, after: hexes(), swatches: swatches().length, selected: selectedIndex() };
  actionsApi.apply(store, { type: 'edit.undo' });
  results.addUndo = { palette: hexes(), swatches: swatches().length, selected: selectedIndex(), removeDisabled: btn('삭제').disabled };
  actionsApi.apply(store, { type: 'edit.redo' });
  results.addRedo = { palette: hexes(), swatches: swatches().length };
  actionsApi.apply(store, { type: 'edit.undo' });

  click(swatches()[1]);
  click(btn('삭제'));
  results.remove = { after: hexes(), swatches: swatches().length, selected: selectedIndex() };
  actionsApi.apply(store, { type: 'edit.undo' });
  results.removeUndo = { palette: hexes(), swatches: swatches().length, selected: selectedIndex() };

  click(swatches()[2]);
  click(btn('←'));
  results.moveLeft = { after: hexes(), selected: selectedIndex() };
  actionsApi.apply(store, { type: 'edit.undo' });
  results.moveLeftUndo = { palette: hexes(), swatches: swatches().length, selected: selectedIndex() };

  click(swatches()[0]);
  results.leftDisabledAt0 = btn('←').disabled;
  click(btn('→'));
  results.moveRight = { after: hexes(), selected: selectedIndex() };
  actionsApi.apply(store, { type: 'edit.undo' });
  results.moveRightUndo = { palette: hexes(), swatches: swatches().length, selected: selectedIndex() };
  // 같은 색 추가(이미 있음)
  click(swatches()[1]);
  click(btn('주 색 추가'));
  results.addExisting = { palette: hexes(), selected: selectedIndex(), primary: primaryHex() };
  // 마지막 견본을 지우기
  click(swatches()[2]);
  click(btn('삭제'));
  results.removeLast = { palette: hexes(), selected: selectedIndex() };
  actionsApi.apply(store, { type: 'edit.undo' });
  out.edit = results;

  // 기준 5: palette.set
  actionsApi.apply(store, { type: 'palette.set', colors: [K, C, W, M, Y] });
  const set5 = { palette: hexes().length, swatches: swatches().length, titles: swatches().map((s) => s.title) };
  actionsApi.apply(store, { type: 'palette.set', colors: [Y] });
  const set1 = { palette: hexes().length, swatches: swatches().length };
  actionsApi.apply(store, { type: 'palette.set', colors: [] });
  const empty = q<HTMLElement>(palettePanel.el, '.pxe-palette-hint');
  const set0 = {
    palette: hexes().length, swatches: swatches().length, emptyHintShown: !empty.hidden,
    disabled: { add: btn('주 색 추가').disabled, remove: btn('삭제').disabled, left: btn('←').disabled, right: btn('→').disabled },
  };
  actionsApi.apply(store, { type: 'edit.undo' });
  const undoToOne = { palette: hexes().length, swatches: swatches().length };
  actionsApi.apply(store, { type: 'edit.undo' });
  const undoToFive = { palette: hexes().length, swatches: swatches().length };
  out.paletteSet = { set5, set1, set0, undoToOne, undoToFive };

  // 다른 색으로 같은 길이 교체(palette.update)
  actionsApi.apply(store, { type: 'palette.update', index: 0, color: M });
  out.paletteUpdate = { first: hexes()[0], firstSwatchTitle: swatches()[0].title };

  // 불러오기(비동기)
  click(swatches()[3]);
  const selBeforeImport = selectedIndex();
  click(btn('불러오기'));
  await new Promise((r) => setTimeout(r, 50));
  out.import = { selBeforeImport, palette: hexes(), swatches: swatches().length, selected: selectedIndex() };

  // 문서 교체
  click(swatches()[1]);
  store.replaceDocument(documentApi.create({ width: 2, height: 2, palette: [K, C, W, M] }));
  out.replace = { swatches: swatches().length, selected: selectedIndex(), removeDisabled: btn('삭제').disabled };

  // 저장 버튼
  click(btn('.hex 저장'));
  click(btn('.gpl 저장'));
  out.log = log.slice();
  out.styles = {
    swatchSize: getComputedStyle(swatches()[0]).width + ' x ' + getComputedStyle(swatches()[0]).height,
    gridCols: getComputedStyle(grid).gridTemplateColumns,
    accentVar: getComputedStyle(document.documentElement).getPropertyValue('--pxe-accent'),
  };
  out.done = true;
  return out;
}

// ui-input 명세(Space keydown을 window 캡처 단계에서 preventDefault)를 흉내 내 초점 남은 버튼이 눌리는지 본다
if (new URLSearchParams(location.search).get('spaceguard') === '1') {
  window.addEventListener('keydown', (e) => { if (e.code === 'Space') e.preventDefault(); }, true);
}
if (new URLSearchParams(location.search).get('auto') === '1') {
  auto().then(
    (out) => {
      (window as unknown as { __qa: unknown }).__qa = out;
      q<HTMLElement>(document, '#out').textContent = JSON.stringify(out, null, 1);
    },
    (e: unknown) => {
      q<HTMLElement>(document, '#out').textContent = 'ERROR ' + String(e instanceof Error ? e.stack : e);
    },
  );
}
