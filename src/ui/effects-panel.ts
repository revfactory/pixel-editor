// 효과 패널: 외곽선 생성과 색 교체의 설정·적용 버튼.
// 설정은 effects.set으로 저장소에 두고, 적용 버튼은 저장소의 현재 설정 그대로 outline.apply·colorReplace.apply를 보낸다.
// 그래서 버튼으로 적용한 결과와 같은 설정으로 액션을 직접 보낸 결과가 같다.
// 모듈 최상위에서 document·window에 접근하지 않는다(Node 테스트가 순수 함수를 가져다 쓴다).
import { colorApi } from '../core/color';
import type {
  CoreAction,
  EditorState,
  EffectScope,
  EffectSettings,
  Neighborhood,
  OutlinePlacement,
  RGBA,
  StoreChange,
} from '../core/types';
import { UI_CLASSES, UI_DATA_ATTRS } from './types';
import type { Panel, PanelContext, PanelFactory } from './types';
import './preview.css';

// ─────────────────────────────────────────────────────────────
// 순수 함수와 표시 문구(Node 테스트 대상)
// ─────────────────────────────────────────────────────────────

export const EFFECT_SCOPES: readonly EffectScope[] = ['cel', 'layer', 'frame', 'all'];

/** 범위 표시 문구(계약 EffectScope 주석의 뜻을 화면 문구로 옮긴 것) */
export const EFFECT_SCOPE_LABELS: Readonly<Record<EffectScope, string>> = {
  cel: '현재 셀',
  layer: '현재 레이어 전체 프레임',
  frame: '현재 프레임 전체 레이어',
  all: '전체',
};

export const OUTLINE_PLACEMENTS: readonly OutlinePlacement[] = ['outside', 'inside'];
export const OUTLINE_PLACEMENT_LABELS: Readonly<Record<OutlinePlacement, string>> = {
  outside: '바깥쪽',
  inside: '안쪽',
};

export const NEIGHBORHOODS: readonly Neighborhood[] = [4, 8];
export const NEIGHBORHOOD_LABELS: Readonly<Record<Neighborhood, string>> = {
  4: '4이웃(상하좌우)',
  8: '8이웃(대각선 포함)',
};

// select 값은 문자열이라 계약 타입으로 바꿀 때 단언 대신 값을 하나씩 확인한다
export function parseEffectScope(value: string): EffectScope | null {
  switch (value) {
    case 'cel':
    case 'layer':
    case 'frame':
    case 'all':
      return value;
    default:
      return null;
  }
}

export function parseOutlinePlacement(value: string): OutlinePlacement | null {
  switch (value) {
    case 'outside':
    case 'inside':
      return value;
    default:
      return null;
  }
}

export function parseNeighborhood(value: string): Neighborhood | null {
  if (value === '4') return 4;
  if (value === '8') return 8;
  return null;
}

/** 효과 패널의 색 칸: 외곽선 색, 색 교체의 바꿀 색, 새 색 */
export type EffectColorField = 'outline' | 'replaceFrom' | 'replaceTo';

export function effectColor(effects: EffectSettings, field: EffectColorField): RGBA {
  switch (field) {
    case 'outline':
      return effects.outline.color;
    case 'replaceFrom':
      return effects.replace.from;
    case 'replaceTo':
      return effects.replace.to;
  }
}

/** 색 칸 하나를 바꾸는 effects.set 패치. 패치는 한 단계 얕은 병합이라 하위 객체를 통째로 만든다 */
export function effectsColorPatch(effects: EffectSettings, field: EffectColorField, color: RGBA): Partial<EffectSettings> {
  switch (field) {
    case 'outline':
      return { outline: { ...effects.outline, color } };
    case 'replaceFrom':
      return { replace: { ...effects.replace, from: color } };
    case 'replaceTo':
      return { replace: { ...effects.replace, to: color } };
  }
}

export type OutlineApplyAction = Extract<CoreAction, { readonly type: 'outline.apply' }>;
export type ColorReplaceApplyAction = Extract<CoreAction, { readonly type: 'colorReplace.apply' }>;

/** '외곽선 적용' 버튼이 보내는 액션: 저장된 외곽선 설정과 범위를 그대로 담는다 */
export function outlineApplyAction(effects: EffectSettings): OutlineApplyAction {
  const { placement, neighbors, color } = effects.outline;
  return { type: 'outline.apply', options: { placement, neighbors, color }, scope: effects.scope };
}

/** '색 교체' 버튼이 보내는 액션 */
export function colorReplaceAction(effects: EffectSettings): ColorReplaceApplyAction {
  return { type: 'colorReplace.apply', from: effects.replace.from, to: effects.replace.to, scope: effects.scope };
}

// ─────────────────────────────────────────────────────────────
// 패널
// ─────────────────────────────────────────────────────────────

function setInvalid(el: HTMLElement, bad: boolean): void {
  el.classList.toggle(UI_CLASSES.invalid, bad);
  if (bad) el.setAttribute('aria-invalid', 'true');
  else el.removeAttribute('aria-invalid');
}

type ColorSource = 'primary' | 'secondary';

const COLOR_SOURCE_LABELS: Readonly<Record<ColorSource, string>> = { primary: '주 색', secondary: '보조 색' };

interface ColorFieldView {
  readonly field: EffectColorField;
  readonly input: HTMLInputElement;
  readonly swatch: HTMLElement;
  readonly sources: readonly { readonly source: ColorSource; readonly button: HTMLButtonElement }[];
}

export const createEffectsPanel: PanelFactory = (ctx: PanelContext): Panel => {
  const doc = document;
  let destroyed = false;

  const el = doc.createElement('section');
  el.classList.add(UI_CLASSES.panel, 'pxe-effects-panel');
  el.setAttribute('aria-label', '효과');

  const title = doc.createElement('div');
  title.className = UI_CLASSES.panelTitle;
  title.textContent = '효과';

  function current(): EditorState {
    return ctx.store.getState();
  }

  function setEffects(patch: Partial<EffectSettings>): void {
    ctx.dispatch({ type: 'effects.set', patch });
  }

  function section(text: string, extraClass: string): HTMLElement {
    const box = doc.createElement('div');
    box.classList.add('pxe-effects-section', extraClass);
    const sub = doc.createElement('div');
    sub.className = 'pxe-effects-subtitle';
    sub.textContent = text;
    box.appendChild(sub);
    return box;
  }

  function fieldRow(labelText: string, tag: 'label' | 'div'): HTMLElement {
    const row = doc.createElement(tag);
    row.classList.add(UI_CLASSES.row, 'pxe-effects-field');
    const label = doc.createElement('span');
    label.className = 'pxe-effects-label';
    label.textContent = labelText;
    row.appendChild(label);
    return row;
  }

  function makeSelect(name: string, options: readonly { readonly value: string; readonly text: string }[]): HTMLSelectElement {
    const select = doc.createElement('select');
    select.name = name;
    select.className = UI_CLASSES.input;
    for (const o of options) {
      const option = doc.createElement('option');
      option.value = o.value;
      option.textContent = o.text;
      select.appendChild(option);
    }
    return select;
  }

  function scopeSelect(name: string): HTMLSelectElement {
    const select = makeSelect(
      name,
      EFFECT_SCOPES.map((s) => ({ value: s, text: EFFECT_SCOPE_LABELS[s] })),
    );
    select.addEventListener('change', () => {
      const scope = parseEffectScope(select.value);
      if (scope !== null) setEffects({ scope });
    });
    return select;
  }

  function colorField(
    parent: HTMLElement,
    labelText: string,
    field: EffectColorField,
    name: string,
    sources: readonly ColorSource[],
  ): ColorFieldView {
    const row = fieldRow(labelText, 'div');
    const swatch = doc.createElement('span');
    swatch.className = UI_CLASSES.swatch;
    swatch.setAttribute('aria-hidden', 'true');

    const input = doc.createElement('input');
    input.type = 'text';
    input.name = name;
    input.classList.add(UI_CLASSES.input, 'pxe-effects-hex');
    input.title = `${labelText} hex(#rgb, #rrggbb, #rrggbbaa). Enter로 적용`;
    input.setAttribute('aria-label', `${labelText} hex`);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.addEventListener('input', () => {
      const text = input.value.trim();
      setInvalid(input, text !== '' && colorApi.parseHex(text) === null);
    });
    input.addEventListener('change', () => {
      const color = colorApi.parseHex(input.value);
      if (color === null) {
        setInvalid(input, true);
        return;
      }
      setInvalid(input, false);
      // 저장된 값과 같은 색이면 저장소가 알리지 않아 syncEffects가 불리지 않는다. 표기를 여기서 맞춘다
      input.value = colorApi.toHex(color);
      setEffects(effectsColorPatch(current().effects, field, color));
    });
    row.append(swatch, input);

    const buttons: { readonly source: ColorSource; readonly button: HTMLButtonElement }[] = [];
    for (const source of sources) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = UI_CLASSES.button;
      button.textContent = COLOR_SOURCE_LABELS[source];
      button.setAttribute(UI_DATA_ATTRS.action, 'effects.set');
      button.setAttribute('data-color-source', source);
      button.setAttribute('data-color-field', field);
      button.addEventListener('click', () => {
        const state = current();
        setEffects(effectsColorPatch(state.effects, field, source === 'primary' ? state.primary : state.secondary));
      });
      buttons.push({ source, button });
      row.appendChild(button);
    }
    parent.appendChild(row);
    return { field, input, swatch, sources: buttons };
  }

  // 외곽선
  const outlineBox = section('외곽선', 'pxe-effects-outline');
  const placementRow = fieldRow('위치', 'label');
  const placementSelect = makeSelect(
    'outline-placement',
    OUTLINE_PLACEMENTS.map((p) => ({ value: p, text: OUTLINE_PLACEMENT_LABELS[p] })),
  );
  placementSelect.addEventListener('change', () => {
    const placement = parseOutlinePlacement(placementSelect.value);
    if (placement !== null) setEffects({ outline: { ...current().effects.outline, placement } });
  });
  placementRow.appendChild(placementSelect);

  const neighborsRow = fieldRow('이웃', 'label');
  const neighborsSelect = makeSelect(
    'outline-neighbors',
    NEIGHBORHOODS.map((n) => ({ value: String(n), text: NEIGHBORHOOD_LABELS[n] })),
  );
  neighborsSelect.addEventListener('change', () => {
    const neighbors = parseNeighborhood(neighborsSelect.value);
    if (neighbors !== null) setEffects({ outline: { ...current().effects.outline, neighbors } });
  });
  neighborsRow.appendChild(neighborsSelect);
  outlineBox.append(placementRow, neighborsRow);

  const outlineColor = colorField(outlineBox, '색', 'outline', 'outline-color', ['primary']);

  const outlineScopeRow = fieldRow('범위', 'label');
  const outlineScope = scopeSelect('outline-scope');
  outlineScopeRow.appendChild(outlineScope);

  const outlineApply = doc.createElement('button');
  outlineApply.type = 'button';
  outlineApply.classList.add(UI_CLASSES.button, 'pxe-effects-apply');
  outlineApply.textContent = '외곽선 적용';
  outlineApply.setAttribute(UI_DATA_ATTRS.action, 'outline.apply');
  outlineApply.addEventListener('click', () => {
    // 클릭 시점의 저장소 설정을 읽는다(화면에 그려 둔 값이 아니라)
    ctx.dispatch(outlineApplyAction(current().effects));
  });
  outlineBox.append(outlineScopeRow, outlineApply);

  // 색 교체
  const replaceBox = section('색 교체', 'pxe-effects-replace');
  const replaceFrom = colorField(replaceBox, '바꿀 색', 'replaceFrom', 'replace-from', ['primary', 'secondary']);
  const replaceTo = colorField(replaceBox, '새 색', 'replaceTo', 'replace-to', ['primary', 'secondary']);

  const replaceScopeRow = fieldRow('범위', 'label');
  const replaceScope = scopeSelect('replace-scope');
  replaceScopeRow.appendChild(replaceScope);

  const replaceApply = doc.createElement('button');
  replaceApply.type = 'button';
  replaceApply.classList.add(UI_CLASSES.button, 'pxe-effects-apply');
  replaceApply.textContent = '색 교체';
  replaceApply.setAttribute(UI_DATA_ATTRS.action, 'colorReplace.apply');
  replaceApply.addEventListener('click', () => {
    ctx.dispatch(colorReplaceAction(current().effects));
  });
  replaceBox.append(replaceScopeRow, replaceApply);

  el.append(title, outlineBox, replaceBox);

  const colorFields: readonly ColorFieldView[] = [outlineColor, replaceFrom, replaceTo];

  function syncEffects(effects: EffectSettings): void {
    placementSelect.value = effects.outline.placement;
    neighborsSelect.value = String(effects.outline.neighbors);
    // 범위는 두 기능이 같은 설정(EffectSettings.scope)을 쓰므로 두 select가 같은 값을 보인다
    outlineScope.value = effects.scope;
    replaceScope.value = effects.scope;
    const scopeText = EFFECT_SCOPE_LABELS[effects.scope];
    outlineApply.title = `범위: ${scopeText}`;
    replaceApply.title = `범위: ${scopeText}`;
    for (const f of colorFields) {
      const hex = colorApi.toHex(effectColor(effects, f.field));
      f.input.value = hex;
      f.swatch.style.backgroundColor = hex;
      f.swatch.title = hex;
      setInvalid(f.input, false);
    }
  }

  function syncSources(state: EditorState): void {
    for (const f of colorFields) {
      for (const s of f.sources) {
        const hex = colorApi.toHex(s.source === 'primary' ? state.primary : state.secondary);
        s.button.title = `${COLOR_SOURCE_LABELS[s.source]} ${hex} 사용`;
      }
    }
  }

  return {
    el,
    update(state: EditorState, change: StoreChange | null): void {
      if (destroyed) return;
      if (change === null || change.keys.has('effects')) syncEffects(state.effects);
      if (change === null || change.keys.has('primary') || change.keys.has('secondary')) syncSources(state);
    },
    destroy(): void {
      destroyed = true;
      el.remove();
    },
  };
};
