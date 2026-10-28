// 팔레트 패널: 견본 격자, 팔레트 편집 버튼(추가·삭제·←·→), 팔레트 파일 버튼(불러오기·저장).
// 패널은 상태를 직접 바꾸지 않고 dispatch만 한다. 선택 인덱스는 문서 상태가 아니라 이 패널만 가진 화면 상태다.
// Node 테스트가 이 파일을 import하므로 모듈 최상위에서는 document·window에 접근하지 않는다.
import './palette.css';
import { colorApi } from '../core/color';
import type { Action, CoreAction, EditorState, PaletteFormat, RGBA, StoreChange } from '../core/types';
import { colorPanelNeedsUpdate, createSwatchFill, paintSwatch, whenDone } from './color-panel';
import { UI_CLASSES, UI_DATA_ATTRS } from './types';
import type { Panel, PanelContext, PanelFactory } from './types';

/** 선택 인덱스를 바꾸는 작업. clamp는 팔레트가 밖에서 바뀌었을 때(실행 취소, 불러오기) 범위 안으로 맞추기 */
export type SelectionOp = 'remove' | 'moveLeft' | 'moveRight' | 'clamp';

/** 팔레트 편집 버튼 */
export type PaletteEditOp = 'add' | 'remove' | 'moveLeft' | 'moveRight';

/** 견본을 누른 마우스 버튼: 왼쪽은 주 색, 오른쪽은 보조 색 */
export type SwatchButton = 'primary' | 'secondary';

export interface SwatchMark {
  /** 패널에서 고른 견본(UI_CLASSES.active, aria-pressed) */
  readonly selected: boolean;
  /** 주 색과 같은 색(왼쪽 위 표시) */
  readonly primary: boolean;
  /** 보조 색과 같은 색(오른쪽 아래 표시) */
  readonly secondary: boolean;
}

export const PALETTE_EDIT_OPS: readonly PaletteEditOp[] = ['add', 'remove', 'moveLeft', 'moveRight'];
const PALETTE_FORMATS: readonly PaletteFormat[] = ['hex', 'gpl'];

const SWATCH_CLASS = 'pxe-palette-swatch';
const MARK_CLASS = 'pxe-palette-mark';

/**
 * 작업 뒤 선택 인덱스. length는 작업 전 팔레트 길이(clamp는 지금 길이), selected가 -1이면 고른 견본이 없다.
 * - remove: 지운 자리의 다음 색을 고른다. 마지막 색을 지웠으면 새 마지막 색, 팔레트가 비면 -1
 * - moveLeft·moveRight: 옮긴 색을 따라간다. 이미 끝이면 그대로
 * - clamp: 범위를 넘으면 마지막 인덱스
 * length가 0이면 어떤 작업이든 -1이다.
 */
export function nextSelection(length: number, selected: number, op: SelectionOp): number {
  if (!Number.isInteger(length) || length <= 0) return -1;
  if (!Number.isInteger(selected) || selected < 0) return -1;
  const sel = Math.min(selected, length - 1);
  if (op === 'clamp') return sel;
  if (op === 'remove') return length === 1 ? -1 : Math.min(sel, length - 2);
  if (op === 'moveLeft') return Math.max(sel - 1, 0);
  return Math.min(sel + 1, length - 1);
}

/** 편집 버튼이 보낼 액션. 할 수 없는 작업(고른 견본 없음, 이미 끝)이면 null이고 그 버튼은 비활성이다 */
export function paletteEditAction(op: PaletteEditOp, length: number, selected: number, primary: RGBA): CoreAction | null {
  if (op === 'add') return { type: 'palette.add', color: copyColor(primary) };
  if (!Number.isInteger(selected) || selected < 0 || selected >= length) return null;
  if (op === 'remove') return { type: 'palette.remove', index: selected };
  const to = op === 'moveLeft' ? selected - 1 : selected + 1;
  if (to < 0 || to >= length) return null;
  return { type: 'palette.move', from: selected, to };
}

/** 견본 클릭이 보낼 액션. 범위 밖 인덱스면 null */
export function swatchAction(palette: readonly RGBA[], index: number, button: SwatchButton): CoreAction | null {
  if (!Number.isInteger(index) || index < 0 || index >= palette.length) return null;
  const color = copyColor(palette[index]);
  return button === 'primary' ? { type: 'color.setPrimary', color } : { type: 'color.setSecondary', color };
}

/** 견본을 다시 만들어야 하는 알림인가: 첫 호출, 팔레트 변경, 문서 교체 */
export function shouldRebuildSwatches(change: StoreChange | null): boolean {
  if (change === null) return true;
  if (!change.keys.has('doc') || change.doc === null) return false;
  return change.doc.kinds.includes('palette') || change.doc.kinds.includes('replace');
}

export function swatchMarks(palette: readonly RGBA[], primary: RGBA, secondary: RGBA, selected: number): SwatchMark[] {
  return palette.map((c, i) => ({
    selected: i === selected,
    primary: colorApi.equals(c, primary),
    secondary: colorApi.equals(c, secondary),
  }));
}

/** RGBA 네 값이 모두 같은 첫 견본 인덱스. 없으면 -1 */
export function indexOfColor(palette: readonly RGBA[], color: RGBA): number {
  return palette.findIndex((c) => colorApi.equals(c, color));
}

export function samePalette(a: readonly RGBA[], b: readonly RGBA[]): boolean {
  return a.length === b.length && a.every((c, i) => colorApi.equals(c, b[i]));
}

function copyColor(c: RGBA): RGBA {
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

function swatchLabel(index: number, hex: string, mark: SwatchMark): string {
  const roles = [mark.primary ? '주 색' : '', mark.secondary ? '보조 색' : ''].filter((s) => s !== '');
  return `${index + 1}번 ${hex}${roles.length > 0 ? ` (${roles.join(', ')})` : ''}`;
}

interface SwatchView {
  readonly button: HTMLButtonElement;
  readonly hex: string;
  readonly primaryMark: HTMLSpanElement;
  readonly secondaryMark: HTMLSpanElement;
}

function makeButton(text: string, className: string, actionType: Action['type'], title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.title = title;
  b.setAttribute(UI_DATA_ATTRS.action, actionType);
  return b;
}

function makeMark(kind: 'primary' | 'secondary'): HTMLSpanElement {
  const mark = document.createElement('span');
  mark.className = `${MARK_CLASS} ${MARK_CLASS}-${kind}`;
  mark.setAttribute('aria-hidden', 'true');
  mark.hidden = true;
  return mark;
}

export const createPalettePanel: PanelFactory = (ctx: PanelContext): Panel => {
  let destroyed = false;
  let selected = -1;
  /** 지금 견본을 만든 팔레트 배열. 명령은 팔레트 배열을 새로 바꿔 끼우므로 참조가 다르면 다시 만든다 */
  let built: readonly RGBA[] | null = null;
  let swatches: SwatchView[] = [];

  const root = document.createElement('section');
  root.className = `${UI_CLASSES.panel} pxe-palette-panel`;
  root.setAttribute('aria-label', '팔레트');

  const title = document.createElement('div');
  title.className = UI_CLASSES.panelTitle;
  const titleText = document.createElement('span');
  titleText.textContent = '팔레트';
  const count = document.createElement('span');
  count.className = 'pxe-palette-count';
  title.append(titleText, count);

  const grid = document.createElement('div');
  grid.className = 'pxe-palette-grid';
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', '팔레트 견본');

  const empty = document.createElement('p');
  empty.className = 'pxe-palette-hint';
  empty.textContent = "팔레트가 비어 있습니다. '주 색 추가'로 색을 넣으세요.";
  empty.hidden = true;

  const hint = document.createElement('p');
  hint.className = 'pxe-palette-hint';
  hint.textContent = '왼쪽 클릭: 주 색 · 오른쪽 클릭: 보조 색';

  const editButtons: Readonly<Record<PaletteEditOp, HTMLButtonElement>> = {
    add: makeButton('주 색 추가', UI_CLASSES.button, 'palette.add', '주 색을 팔레트 끝에 추가'),
    remove: makeButton('삭제', UI_CLASSES.button, 'palette.remove', '고른 견본 삭제'),
    moveLeft: makeButton('←', UI_CLASSES.iconButton, 'palette.move', '고른 견본을 왼쪽으로 옮기기'),
    moveRight: makeButton('→', UI_CLASSES.iconButton, 'palette.move', '고른 견본을 오른쪽으로 옮기기'),
  };
  editButtons.moveLeft.setAttribute('aria-label', '고른 견본을 왼쪽으로 옮기기');
  editButtons.moveRight.setAttribute('aria-label', '고른 견본을 오른쪽으로 옮기기');

  const importButton = makeButton('불러오기', UI_CLASSES.button, 'palette.import', '.hex·.gpl 팔레트 파일 불러오기');
  const exportButtons: Readonly<Record<PaletteFormat, HTMLButtonElement>> = {
    hex: makeButton('.hex 저장', UI_CLASSES.button, 'palette.export', '팔레트를 .hex 파일로 저장'),
    gpl: makeButton('.gpl 저장', UI_CLASSES.button, 'palette.export', '팔레트를 .gpl(GIMP) 파일로 저장'),
  };
  // 두 저장 버튼의 data-action이 같아 자동화가 구분할 수 있게 형식을 붙인다
  exportButtons.hex.dataset.format = 'hex';
  exportButtons.gpl.dataset.format = 'gpl';

  const editRow = document.createElement('div');
  editRow.className = `${UI_CLASSES.row} pxe-palette-actions`;
  editRow.append(editButtons.add, editButtons.remove, editButtons.moveLeft, editButtons.moveRight);

  const fileRow = document.createElement('div');
  fileRow.className = `${UI_CLASSES.row} pxe-palette-actions`;
  fileRow.append(importButton, exportButtons.hex, exportButtons.gpl);

  root.append(title, grid, empty, hint, editRow, fileRow);

  function build(palette: readonly RGBA[]): void {
    grid.replaceChildren();
    swatches = palette.map((color, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `${UI_CLASSES.swatch} ${SWATCH_CLASS}`;
      button.setAttribute(UI_DATA_ATTRS.index, String(index));
      const hex = colorApi.toHex(color);
      button.title = hex;
      const fill = createSwatchFill();
      const primaryMark = makeMark('primary');
      const secondaryMark = makeMark('secondary');
      button.append(fill, primaryMark, secondaryMark);
      paintSwatch(button, fill, color);
      grid.append(button);
      return { button, hex, primaryMark, secondaryMark };
    });
    built = palette;
    count.textContent = `${palette.length}색`;
    empty.hidden = palette.length > 0;
  }

  function refreshMarks(state: EditorState): void {
    const palette = state.doc.palette;
    const marks = swatchMarks(palette, state.primary, state.secondary, selected);
    swatches.forEach((view, i) => {
      const mark = marks[i];
      if (mark === undefined) return;
      view.button.classList.toggle(UI_CLASSES.active, mark.selected);
      view.button.setAttribute('aria-pressed', mark.selected ? 'true' : 'false');
      view.primaryMark.hidden = !mark.primary;
      view.secondaryMark.hidden = !mark.secondary;
      view.button.setAttribute('aria-label', swatchLabel(i, view.hex, mark));
    });
    for (const op of PALETTE_EDIT_OPS) {
      editButtons[op].disabled = paletteEditAction(op, palette.length, selected, state.primary) === null;
    }
  }

  /** 선택 인덱스를 팔레트 안으로 맞추고, 팔레트가 바뀌었으면 견본을 다시 만든 뒤 표시를 갱신한다 */
  function sync(state: EditorState, forceRebuild: boolean): void {
    const palette = state.doc.palette;
    selected = nextSelection(palette.length, selected, 'clamp');
    if (forceRebuild || built !== palette || swatches.length !== palette.length) build(palette);
    refreshMarks(state);
  }

  function runEdit(op: PaletteEditOp): void {
    const state = ctx.store.getState();
    const action = paletteEditAction(op, state.doc.palette.length, selected, state.primary);
    if (action === null) return;
    // dispatch 중 update가 선택 인덱스를 clamp하므로 작업 전 값을 따로 잡아 둔다
    const before = state.doc.palette.slice();
    const selectedBefore = selected;
    const primary = state.primary;
    whenDone(ctx.dispatch(action), () => {
      if (destroyed) return;
      const now = ctx.store.getState();
      if (op === 'add') {
        // 새로 넣은 색, 또는 이미 있어서 넣지 않은 색의 위치를 고른다
        const index = indexOfColor(now.doc.palette, primary);
        if (index >= 0) selected = index;
      } else if (!samePalette(before, now.doc.palette)) {
        selected = nextSelection(before.length, selectedBefore, op);
      } else {
        selected = selectedBefore;
      }
      sync(now, false);
    });
  }

  function runImport(): void {
    const before = ctx.store.getState().doc.palette.slice();
    whenDone(ctx.dispatch({ type: 'palette.import' }), () => {
      if (destroyed) return;
      const now = ctx.store.getState();
      // 불러온 팔레트에서는 옛 인덱스가 다른 색을 가리키므로 선택을 푼다
      if (!samePalette(before, now.doc.palette)) selected = -1;
      sync(now, false);
    });
  }

  function pick(index: number, button: SwatchButton): void {
    const state = ctx.store.getState();
    const action = swatchAction(state.doc.palette, index, button);
    if (action === null) return;
    if (button === 'primary') selected = index;
    // 주 색이 이미 그 색이면 저장소 알림이 없을 수 있어 dispatch 뒤 직접 표시를 갱신한다
    whenDone(ctx.dispatch(action), () => {
      if (!destroyed) sync(ctx.store.getState(), false);
    });
  }

  function swatchFromEvent(target: EventTarget | null): { readonly button: HTMLElement; readonly index: number } | null {
    if (!(target instanceof Element)) return null;
    const button = target.closest(`[${UI_DATA_ATTRS.index}]`);
    if (!(button instanceof HTMLElement) || !grid.contains(button)) return null;
    const index = Number(button.getAttribute(UI_DATA_ATTRS.index));
    return Number.isInteger(index) ? { button, index } : null;
  }

  grid.addEventListener('click', (e: MouseEvent) => {
    const hit = swatchFromEvent(e.target);
    if (hit === null) return;
    pick(hit.index, 'primary');
    // 마우스로 누른 견본에 초점이 남으면 Space(화면 이동)를 뗄 때 견본이 다시 눌려 주 색이 바뀐다
    if (e.detail > 0) hit.button.blur();
  });

  grid.addEventListener('contextmenu', (e: MouseEvent) => {
    // 견본 사이 틈을 오른쪽 클릭해도 브라우저 메뉴가 뜨지 않게 격자 전체에서 막는다
    e.preventDefault();
    const hit = swatchFromEvent(e.target);
    if (hit === null) return;
    pick(hit.index, 'secondary');
  });

  for (const op of PALETTE_EDIT_OPS) {
    const b = editButtons[op];
    b.addEventListener('click', (e: MouseEvent) => {
      runEdit(op);
      if (e.detail > 0) b.blur();
    });
  }

  importButton.addEventListener('click', (e: MouseEvent) => {
    runImport();
    if (e.detail > 0) importButton.blur();
  });

  for (const format of PALETTE_FORMATS) {
    const b = exportButtons[format];
    b.addEventListener('click', (e: MouseEvent) => {
      whenDone(ctx.dispatch({ type: 'palette.export', format }), () => undefined);
      if (e.detail > 0) b.blur();
    });
  }

  const panel: Panel = {
    el: root,
    update(state: EditorState, change: StoreChange | null): void {
      if (destroyed) return;
      const rebuild = shouldRebuildSwatches(change);
      // 화소·hover 같은 관계없는 알림에서는 아무것도 하지 않는다
      if (!rebuild && !colorPanelNeedsUpdate(change) && built === state.doc.palette) return;
      // 새 문서·열기에서는 옛 선택 인덱스가 의미가 없다
      if (change !== null && change.doc !== null && change.doc.kinds.includes('replace')) selected = -1;
      sync(state, rebuild);
    },
    destroy(): void {
      destroyed = true;
      root.remove();
    },
  };

  // 조립 코드가 update(state, null)을 부르기 전에도 빈 격자가 보이지 않게 지금 상태로 한 번 그린다
  panel.update(ctx.store.getState(), null);
  return panel;
};
