// 색 패널: 주 색·보조 색 견본, hex 입력칸, 맞바꾸기 버튼.
// 패널은 상태를 직접 바꾸지 않고 dispatch만 한다(아키텍처 9절).
// Node 테스트가 이 파일을 import하므로 모듈 최상위에서는 document·window에 접근하지 않는다.
import './palette.css';
import { colorApi } from '../core/color';
import type { ActionResult, CoreAction, EditorState, RGBA, StoreChange } from '../core/types';
import { UI_CLASSES, UI_DATA_ATTRS } from './types';
import type { Panel, PanelContext, PanelFactory } from './types';

export type ColorTarget = 'primary' | 'secondary';

/** 견본 안쪽 색 칸. 반투명 색이면 바깥 견본의 체커보드(UI_CLASSES.checker)가 비쳐 보인다 */
export const SWATCH_FILL_CLASS = 'pxe-color-fill';

export const HEX_INPUT_ERROR = '#RGB, #RRGGBB, #RRGGBBAA 형식의 16진수로 입력하세요.';

const TARGET_LABEL: Readonly<Record<ColorTarget, string>> = { primary: '주 색', secondary: '보조 색' };

export type HexCommit =
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'unchanged'; readonly color: RGBA }
  | { readonly kind: 'dispatch'; readonly color: RGBA; readonly action: CoreAction };

/**
 * hex 입력칸 확정(Enter·blur) 판정. 잘못된 값이면 액션 없이 오류를 돌려준다.
 * 지금 색과 같으면 dispatch하지 않는다(입력칸 글자만 소문자 형식으로 맞춘다).
 */
export function hexCommit(target: ColorTarget, text: string, current: RGBA): HexCommit {
  const color = colorApi.parseHex(text);
  if (color === null) return { kind: 'invalid', message: HEX_INPUT_ERROR };
  if (colorApi.equals(color, current)) return { kind: 'unchanged', color };
  const action: CoreAction =
    target === 'primary' ? { type: 'color.setPrimary', color } : { type: 'color.setSecondary', color };
  return { kind: 'dispatch', color, action };
}

/** 주 색·보조 색이 바뀐 알림(또는 첫 호출)이면 true */
export function colorPanelNeedsUpdate(change: StoreChange | null): boolean {
  return change === null || change.keys.has('primary') || change.keys.has('secondary');
}

/** CSS 색 문자열. 알파는 소수 셋째 자리까지(화면 표시용이라 화소 값에는 쓰지 않는다) */
export function cssColor(c: RGBA): string {
  if (c.a >= 255) return `rgb(${c.r}, ${c.g}, ${c.b})`;
  const alpha = Math.round((c.a / 255) * 1000) / 1000;
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})`;
}

/**
 * dispatch 결과를 기다려 done을 부른다. CoreAction은 바로 결과가 오고 FileAction은 Promise로 온다.
 * Promise가 거부돼도 처리되지 않은 거부가 남지 않도록 ok=false 결과로 바꿔 넘긴다.
 */
export function whenDone(result: ActionResult | Promise<ActionResult>, done: (r: ActionResult) => void): void {
  if (result instanceof Promise) {
    result.then(done, (err: unknown) => done({ ok: false, message: err instanceof Error ? err.message : String(err) }));
    return;
  }
  done(result);
}

export function createSwatchFill(): HTMLSpanElement {
  const fill = document.createElement('span');
  fill.className = SWATCH_FILL_CLASS;
  fill.setAttribute('aria-hidden', 'true');
  return fill;
}

/** 반투명이면 견본에 체커보드를 깔고 그 위 색 칸에 색을 칠한다 */
export function paintSwatch(swatch: HTMLElement, fill: HTMLElement, color: RGBA): void {
  fill.style.backgroundColor = cssColor(color);
  swatch.classList.toggle(UI_CLASSES.checker, color.a < 255);
}

function colorOf(state: EditorState, target: ColorTarget): RGBA {
  return target === 'primary' ? state.primary : state.secondary;
}

interface ColorSwatchView {
  readonly el: HTMLDivElement;
  readonly fill: HTMLSpanElement;
}

interface HexField {
  readonly target: ColorTarget;
  readonly row: HTMLDivElement;
  readonly input: HTMLInputElement;
  readonly error: HTMLParagraphElement;
  /** 마지막으로 상태에서 써 넣은 글자. 이 값과 다르면 사용자가 고치는 중이다 */
  shown: string;
}

// 패널이 여러 번 만들어져도 label·aria-describedby가 가리키는 id가 겹치지 않게 한다
let idSeq = 0;

function makeColorSwatch(target: ColorTarget): ColorSwatchView {
  const el = document.createElement('div');
  el.className = `${UI_CLASSES.swatch} pxe-color-swatch pxe-color-swatch-${target}`;
  el.setAttribute('role', 'img');
  const fill = createSwatchFill();
  el.append(fill);
  return { el, fill };
}

function makeHexField(target: ColorTarget): HexField {
  idSeq += 1;
  const inputId = `pxe-color-${target}-hex-${idSeq}`;
  const errorId = `${inputId}-error`;

  const row = document.createElement('div');
  row.className = `${UI_CLASSES.row} pxe-color-field`;

  const label = document.createElement('label');
  label.className = 'pxe-color-label';
  label.htmlFor = inputId;
  label.textContent = TARGET_LABEL[target];

  const input = document.createElement('input');
  input.type = 'text';
  input.id = inputId;
  input.className = `${UI_CLASSES.input} pxe-color-hex`;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.placeholder = '#rrggbb';
  // 자동화가 "주 색 hex 입력칸"을 찾을 수 있게 이 입력칸이 보내는 액션 type을 붙인다
  input.setAttribute(UI_DATA_ATTRS.action, target === 'primary' ? 'color.setPrimary' : 'color.setSecondary');
  input.setAttribute('aria-describedby', errorId);

  const error = document.createElement('p');
  error.className = 'pxe-color-error';
  error.id = errorId;
  error.hidden = true;
  error.setAttribute('aria-live', 'polite');

  row.append(label, input);
  return { target, row, input, error, shown: '' };
}

function showError(field: HexField, message: string): void {
  field.input.setAttribute('aria-invalid', 'true');
  field.input.classList.add(UI_CLASSES.invalid);
  field.error.textContent = message;
  field.error.hidden = false;
}

function clearError(field: HexField): void {
  field.input.removeAttribute('aria-invalid');
  field.input.classList.remove(UI_CLASSES.invalid);
  field.error.textContent = '';
  field.error.hidden = true;
}

/**
 * 입력칸을 상태 색으로 맞춘다. force가 아니면 사용자가 고치고 있는 글자(초점이 있고 shown과 다름)는 덮어쓰지 않는다.
 */
function syncField(field: HexField, color: RGBA, force: boolean): void {
  const hex = colorApi.toHex(color);
  const focused = field.input.ownerDocument.activeElement === field.input;
  if (!force && focused && field.input.value !== field.shown) return;
  field.input.value = hex;
  field.shown = hex;
  clearError(field);
}

function paintColorSwatch(view: ColorSwatchView, target: ColorTarget, color: RGBA): void {
  paintSwatch(view.el, view.fill, color);
  const text = `${TARGET_LABEL[target]} ${colorApi.toHex(color)}`;
  view.el.title = text;
  view.el.setAttribute('aria-label', text);
}

export const createColorPanel: PanelFactory = (ctx: PanelContext): Panel => {
  let destroyed = false;

  const root = document.createElement('section');
  root.className = `${UI_CLASSES.panel} pxe-color-panel`;
  root.setAttribute('aria-label', '색');

  const title = document.createElement('div');
  title.className = UI_CLASSES.panelTitle;
  title.textContent = '색';

  const top = document.createElement('div');
  top.className = `${UI_CLASSES.row} pxe-color-top`;
  const pair = document.createElement('div');
  pair.className = 'pxe-color-pair';
  const primarySwatch = makeColorSwatch('primary');
  const secondarySwatch = makeColorSwatch('secondary');
  // 주 색 견본을 뒤에 넣어 겹친 부분에서 주 색이 위에 보이게 한다(palette.css의 z-index와 같은 순서)
  pair.append(secondarySwatch.el, primarySwatch.el);

  const swap = document.createElement('button');
  swap.type = 'button';
  swap.className = UI_CLASSES.iconButton;
  swap.textContent = '⇄';
  swap.title = 'X';
  swap.setAttribute('aria-label', '주 색과 보조 색 바꾸기 (X)');
  swap.setAttribute(UI_DATA_ATTRS.action, 'color.swap');
  top.append(pair, swap);

  const fields: Readonly<Record<ColorTarget, HexField>> = {
    primary: makeHexField('primary'),
    secondary: makeHexField('secondary'),
  };

  root.append(title, top, fields.primary.row, fields.primary.error, fields.secondary.row, fields.secondary.error);

  function commit(field: HexField): void {
    const state = ctx.store.getState();
    const result = hexCommit(field.target, field.input.value, colorOf(state, field.target));
    if (result.kind === 'invalid') {
      // 상태는 그대로 두고 입력칸에만 오류를 보인다
      showError(field, result.message);
      return;
    }
    if (result.kind === 'unchanged') {
      syncField(field, colorOf(state, field.target), true);
      return;
    }
    whenDone(ctx.dispatch(result.action), (r) => {
      if (destroyed) return;
      if (!r.ok) {
        showError(field, r.message ?? '색을 바꾸지 못했습니다.');
        return;
      }
      syncField(field, colorOf(ctx.store.getState(), field.target), true);
    });
  }

  for (const field of [fields.primary, fields.secondary]) {
    field.input.addEventListener('keydown', (e: KeyboardEvent) => {
      // 한글 조합 중 Enter는 조합을 끝내는 키라 확정으로 보지 않는다
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(field);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        syncField(field, colorOf(ctx.store.getState(), field.target), true);
        field.input.blur();
      }
    });
    field.input.addEventListener('blur', () => {
      // Enter로 이미 확정했거나 고친 글자가 없으면 다시 확정하지 않는다
      if (destroyed || field.input.value === field.shown) return;
      commit(field);
    });
  }

  swap.addEventListener('click', (e: MouseEvent) => {
    whenDone(ctx.dispatch({ type: 'color.swap' }), () => undefined);
    // 마우스로 누른 버튼에 초점이 남으면 Space(화면 이동)를 뗄 때 버튼이 다시 눌린다
    if (e.detail > 0) swap.blur();
  });

  const panel: Panel = {
    el: root,
    update(state: EditorState, change: StoreChange | null): void {
      if (destroyed || !colorPanelNeedsUpdate(change)) return;
      if (change === null || change.keys.has('primary')) {
        paintColorSwatch(primarySwatch, 'primary', state.primary);
        syncField(fields.primary, state.primary, false);
      }
      if (change === null || change.keys.has('secondary')) {
        paintColorSwatch(secondarySwatch, 'secondary', state.secondary);
        syncField(fields.secondary, state.secondary, false);
      }
    },
    destroy(): void {
      destroyed = true;
      root.remove();
    },
  };

  // 조립 코드가 update(state, null)을 부르기 전에도 빈 견본이 보이지 않게 지금 상태로 한 번 그린다
  panel.update(ctx.store.getState(), null);
  return panel;
};
