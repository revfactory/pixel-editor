// 툴바: 도구 버튼(TOOL_IDS 순서)과 현재 도구에 맞는 도구 옵션.
// 상태는 직접 바꾸지 않고 tool.select·toolOptions.set을 dispatch한다.
import { BRUSH_SIZES, TOOL_IDS, TOOL_INFO } from '../core/types';
import type { BrushSize, EditorState, FillMode, StoreChange, ToolId, ToolOptions } from '../core/types';
import { isRelevant, makeButton, runAction, setPressed } from './shell';
import { UI_CLASSES, UI_DATA_ATTRS } from './types';
import type { Panel, PanelContext, PanelFactory } from './types';

/** 툴바에서 고칠 수 있는 도구 옵션. symmetryAxis2는 화면에서 고치지 않는다(null이면 가운데) */
export type ToolOptionKey = Exclude<keyof ToolOptions, 'symmetryAxis2'>;

/** 옵션 묶음 표시 순서 */
export const TOOL_OPTION_ORDER: readonly ToolOptionKey[] = ['brushSize', 'pixelPerfect', 'fillMode', 'shapeFilled', 'symmetry'];

// 각 도구가 실제로 읽는 옵션만 보인다(tools-paint·tools-shape-select 명세).
// 지우개는 펜과 같은 경로로 칠하므로 픽셀 퍼펙트도 적용되고, 직선은 브러시 크기와 대칭만 쓴다.
const OPTIONS_BY_TOOL: Readonly<Record<ToolId, readonly ToolOptionKey[]>> = {
  pen: ['brushSize', 'pixelPerfect', 'symmetry'],
  eraser: ['brushSize', 'pixelPerfect', 'symmetry'],
  fill: ['fillMode'],
  eyedropper: [],
  line: ['brushSize', 'symmetry'],
  rect: ['brushSize', 'shapeFilled', 'symmetry'],
  ellipse: ['brushSize', 'shapeFilled', 'symmetry'],
  select: [],
  move: [],
};

/** 도구 아래에 보일 옵션 키(TOOL_OPTION_ORDER 순서, 순수 함수) */
export function toolOptionKeys(tool: ToolId): readonly ToolOptionKey[] {
  return OPTIONS_BY_TOOL[tool];
}

export interface ToolButtonModel {
  readonly tool: ToolId;
  readonly label: string;
  /** 툴팁 '{라벨} ({키})' */
  readonly title: string;
  /** 버튼 오른쪽에 작게 보이는 키. 'Shift+'는 '⇧'로 줄인다(툴바 폭이 좁다) */
  readonly keyHint: string;
  readonly pressed: boolean;
}

/** 도구 버튼 목록(TOOL_IDS 순서). current만 pressed(순수 함수) */
export function toolButtonModels(current: ToolId): readonly ToolButtonModel[] {
  return TOOL_IDS.map((tool) => {
    const info = TOOL_INFO[tool];
    return {
      tool,
      label: info.label,
      title: `${info.label} (${info.key})`,
      keyHint: info.key.replace('Shift+', '⇧'),
      pressed: tool === current,
    };
  });
}

const FILL_MODES: readonly { readonly mode: FillMode; readonly label: string; readonly title: string }[] = [
  { mode: 'contiguous', label: '연속', title: '같은 색으로 이어진 영역만 채우기' },
  { mode: 'global', label: '전역', title: '셀 전체에서 같은 색을 모두 채우기' },
];

type BooleanOptionKey = 'pixelPerfect' | 'shapeFilled' | 'symmetry';

const TOGGLE_TEXT: Readonly<Record<BooleanOptionKey, { readonly label: string; readonly title: string }>> = {
  pixelPerfect: { label: '픽셀 퍼펙트', title: '펜 획의 L자 모서리 화소를 지운다(크기 1일 때만 적용)' },
  shapeFilled: { label: '도형 채우기', title: '사각형·타원 안쪽까지 칠하기' },
  symmetry: { label: '좌우 대칭', title: '문서 가운데 세로축을 기준으로 좌우 대칭으로 그리기' },
};

const TOOLBAR_KEYS: readonly (keyof EditorState)[] = ['tool', 'toolOptions'];

export const createToolbar: PanelFactory = (ctx: PanelContext): Panel => {
  const doc = document;
  const ac = new AbortController();
  const on = (btn: HTMLButtonElement, fn: () => void): void => {
    btn.addEventListener('click', fn, { signal: ac.signal });
  };
  const setOptions = (patch: Partial<ToolOptions>): void => {
    runAction(ctx.dispatch, { type: 'toolOptions.set', patch });
  };

  const el = doc.createElement('div');
  el.className = 'pxe-toolbar-panel';

  // 도구 버튼
  const toolsEl = doc.createElement('div');
  toolsEl.className = 'pxe-toolbar-tools';
  toolsEl.setAttribute('role', 'toolbar');
  toolsEl.setAttribute('aria-orientation', 'vertical');
  toolsEl.setAttribute('aria-label', '도구');
  const toolButtons = new Map<ToolId, HTMLButtonElement>();
  for (const m of toolButtonModels('pen')) {
    const btn = makeButton(doc, { label: '', title: m.title });
    btn.classList.add('pxe-toolbar-tool');
    btn.setAttribute(UI_DATA_ATTRS.tool, m.tool);
    const label = doc.createElement('span');
    label.textContent = m.label;
    const key = doc.createElement('span');
    key.className = 'pxe-toolbar-key';
    key.textContent = m.keyHint;
    key.setAttribute('aria-hidden', 'true');
    btn.replaceChildren(label, key);
    const tool = m.tool;
    on(btn, () => runAction(ctx.dispatch, { type: 'tool.select', tool }));
    toolButtons.set(tool, btn);
    toolsEl.append(btn);
  }

  // 도구 옵션
  const optionsEl = doc.createElement('div');
  optionsEl.className = 'pxe-toolbar-options';
  optionsEl.setAttribute('aria-label', '도구 옵션');
  const optionsTitle = doc.createElement('div');
  optionsTitle.className = UI_CLASSES.panelTitle;
  optionsTitle.textContent = '도구 옵션';
  const emptyEl = doc.createElement('p');
  emptyEl.className = 'pxe-toolbar-empty';
  emptyEl.textContent = '옵션 없음';
  optionsEl.append(optionsTitle);

  const groups = new Map<ToolOptionKey, HTMLElement>();
  const makeGroup = (key: ToolOptionKey, labelText: string | null): HTMLElement => {
    const g = doc.createElement('div');
    g.className = 'pxe-toolbar-group';
    g.setAttribute('data-option', key);
    if (labelText !== null) {
      const l = doc.createElement('span');
      l.className = 'pxe-toolbar-label';
      l.textContent = labelText;
      g.append(l);
    }
    groups.set(key, g);
    return g;
  };
  const makeChoices = (): HTMLElement => {
    const row = doc.createElement('div');
    row.className = `${UI_CLASSES.row} pxe-toolbar-choices`;
    return row;
  };

  // 브러시 크기 1~4
  const sizeButtons = new Map<BrushSize, HTMLButtonElement>();
  const sizeGroup = makeGroup('brushSize', '크기');
  {
    const row = makeChoices();
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', '브러시 크기');
    for (const size of BRUSH_SIZES) {
      const btn = makeButton(doc, { label: String(size), title: `브러시 크기 ${size}화소`, icon: true });
      btn.setAttribute('data-value', String(size));
      on(btn, () => setOptions({ brushSize: size }));
      sizeButtons.set(size, btn);
      row.append(btn);
    }
    sizeGroup.append(row);
  }

  // 켜고 끄는 옵션: 버튼을 누를 때의 현재 값을 뒤집는다
  const toggleButtons = new Map<BooleanOptionKey, HTMLButtonElement>();
  const makeToggle = (key: BooleanOptionKey): HTMLElement => {
    const g = makeGroup(key, null);
    const text = TOGGLE_TEXT[key];
    const btn = makeButton(doc, { label: text.label, title: text.title });
    btn.classList.add('pxe-toolbar-toggle');
    on(btn, () => {
      const current = ctx.store.getState().toolOptions[key];
      if (key === 'pixelPerfect') setOptions({ pixelPerfect: !current });
      else if (key === 'shapeFilled') setOptions({ shapeFilled: !current });
      else setOptions({ symmetry: !current });
    });
    toggleButtons.set(key, btn);
    g.append(btn);
    return g;
  };

  // 채우기 방식
  const fillButtons = new Map<FillMode, HTMLButtonElement>();
  const fillGroup = makeGroup('fillMode', '채우기 방식');
  {
    const row = makeChoices();
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', '채우기 방식');
    for (const f of FILL_MODES) {
      const btn = makeButton(doc, { label: f.label, title: f.title });
      btn.setAttribute('data-value', f.mode);
      const mode = f.mode;
      on(btn, () => setOptions({ fillMode: mode }));
      fillButtons.set(mode, btn);
      row.append(btn);
    }
    fillGroup.append(row);
  }

  const pixelPerfectGroup = makeToggle('pixelPerfect');
  const shapeFilledGroup = makeToggle('shapeFilled');
  const symmetryGroup = makeToggle('symmetry');
  // 보이는 순서는 TOOL_OPTION_ORDER와 같다
  optionsEl.append(sizeGroup, pixelPerfectGroup, fillGroup, shapeFilledGroup, symmetryGroup, emptyEl);

  el.append(toolsEl, optionsEl);

  return {
    el,
    update(state: EditorState, change: StoreChange | null): void {
      if (!isRelevant(change, TOOLBAR_KEYS)) return;
      for (const m of toolButtonModels(state.tool)) {
        const btn = toolButtons.get(m.tool);
        if (btn !== undefined) setPressed(btn, m.pressed);
      }

      const visible = toolOptionKeys(state.tool);
      for (const [key, g] of groups) g.hidden = !visible.includes(key);
      emptyEl.hidden = visible.length > 0;

      const o = state.toolOptions;
      for (const [size, btn] of sizeButtons) setPressed(btn, size === o.brushSize);
      for (const [mode, btn] of fillButtons) setPressed(btn, mode === o.fillMode);
      for (const [key, btn] of toggleButtons) setPressed(btn, o[key]);
    },
    destroy(): void {
      ac.abort();
      el.remove();
    },
  };
};
