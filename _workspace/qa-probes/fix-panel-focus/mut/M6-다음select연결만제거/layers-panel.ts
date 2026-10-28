// 레이어 패널: 맨 위 레이어부터 행을 보이고 보이기·이름·선택·불투명도·추가·삭제·순서 변경을 dispatch한다.
// 패널은 상태를 직접 바꾸지 않는다. update에서는 행을 새로 만들지 않고 레이어 id로 기존 행을 찾아 고친다.
// 행을 매번 새로 만들면 첫 클릭(선택)으로 행이 바뀐 뒤 두 번째 클릭이 새 요소에 떨어져 더블클릭(이름 바꾸기)이 끊기기 때문이다.
import './timeline.css';
import type { ActionType, CoreAction, EditorState, Layer, LayerId, PixelDocument, StoreChange } from '../../../../../src/core/types';
import { DEFAULT_KEYMAP, UI_CLASSES, UI_DATA_ATTRS, type Panel, type PanelContext, type PanelFactory } from '../../../../../src/ui/types';

// ─────────────────────────────────────────────────────────────
// 순수 함수(Node 테스트 대상)
// ─────────────────────────────────────────────────────────────

/** 화면 행 순서. doc.layers는 0번이 맨 아래이므로 뒤집어 맨 위 레이어를 먼저 둔다. 원본 배열은 바꾸지 않는다 */
export function layerRowsTopDown(doc: PixelDocument): Layer[] {
  return doc.layers.slice().reverse();
}

export interface LayerButtonStates {
  readonly canRemove: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

/** 삭제·위로·아래로 버튼을 켤지. 마지막 1개는 지울 수 없고, 맨 위·맨 아래에서는 더 옮길 수 없다 */
export function layerButtonStates(doc: PixelDocument, activeLayerId: LayerId): LayerButtonStates {
  const i = doc.layers.findIndex((l) => l.id === activeLayerId);
  return {
    canRemove: doc.layers.length > 1,
    canMoveUp: i >= 0 && i < doc.layers.length - 1,
    canMoveDown: i > 0,
  };
}

export type LayerMoveDirection = 'up' | 'down';

/** '위로'는 doc.layers 인덱스 + 1, '아래로'는 - 1. 끝에서는 옮길 곳이 없어 null */
export function layerMoveAction(doc: PixelDocument, layerId: LayerId, dir: LayerMoveDirection): CoreAction | null {
  const i = doc.layers.findIndex((l) => l.id === layerId);
  if (i < 0) return null;
  const toIndex = dir === 'up' ? i + 1 : i - 1;
  if (toIndex < 0 || toIndex >= doc.layers.length) return null;
  return { type: 'layer.move', layerId, toIndex };
}

/** 이름 입력 확정. 앞뒤 공백을 지운 값이 비었거나 지금 이름과 같으면 보낼 것이 없어 null */
export function renameAction(layer: Layer, text: string): CoreAction | null {
  const name = text.trim();
  if (name === '' || name === layer.name) return null;
  return { type: 'layer.setProps', layerId: layer.id, props: { name } };
}

export function visibilityAction(layerId: LayerId, visible: boolean): CoreAction {
  return { type: 'layer.setProps', layerId, props: { visible } };
}

/** 슬라이더·숫자 표시용 0~100 정수 */
export function opacityToPercent(opacity: number): number {
  if (!Number.isFinite(opacity)) return 100;
  return Math.min(Math.max(Math.round(opacity * 100), 0), 100);
}

/** 슬라이더 값(0~100)을 layer.setProps opacity(값/100)로 바꾼다. 숫자가 아니면 null */
export function opacityAction(layerId: LayerId, percent: number): CoreAction | null {
  if (!Number.isFinite(percent)) return null;
  const p = Math.min(Math.max(Math.round(percent), 0), 100);
  return { type: 'layer.setProps', layerId, props: { opacity: p / 100 } };
}

/** 키 이벤트에서 입력칸 확정·취소 판정에 쓰는 값(Node 테스트에서 가짜 이벤트로 만들 수 있게) */
export interface EditKeyLike {
  readonly code: string;
  readonly key: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export type EditKeyIntent = 'commit' | 'cancel' | null;

/**
 * 입력칸의 Enter(확정)·Esc(취소) 판정.
 * 한글 조합 중 Enter는 글자를 확정하는 키라 무시한다. Safari는 조합 중에 isComposing 대신 keyCode 229만 준다.
 */
export function editKeyIntent(e: EditKeyLike): EditKeyIntent {
  if (e.isComposing === true || e.keyCode === 229) return null;
  if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter') return 'commit';
  if (e.code === 'Escape' || e.key === 'Escape') return 'cancel';
  return null;
}

/**
 * 초점 해제 판단에 넘기는 이벤트.
 * - pointerdown: 컨트롤(또는 컨트롤을 감싼 label)을 포인터로 눌렀다. releaseOnPointerUp은 change·click 없이 포인터를 떼기만 해도 초점을 풀지
 * - keydown: 컨트롤에 초점이 있는 채로 키를 눌렀다(키보드 조작 시작)
 * - change·click: 조작이 확정됐다(체크박스는 click, range·select는 change)
 * - pointerup: 포인터를 뗐고, 같은 입력에서 이어지는 change·click 처리까지 끝났다
 */
export type FocusTrackEvent =
  | { readonly type: 'pointerdown'; readonly releaseOnPointerUp: boolean }
  | { readonly type: 'keydown' | 'change' | 'click' | 'pointerup' };

export interface FocusTrackState {
  /** 이 컨트롤에서 pointerdown이 있었고 그 조작이 아직 끝나지 않았다 */
  readonly armed: boolean;
  /** armed일 때, change·click 없이 포인터를 떼기만 해도 초점을 푸는지 */
  readonly releaseOnPointerUp: boolean;
}

export const FOCUS_TRACK_IDLE: FocusTrackState = { armed: false, releaseOnPointerUp: false };

export interface FocusTrackResult {
  readonly state: FocusTrackState;
  /** true면 지금 컨트롤의 초점을 푼다(blur) */
  readonly release: boolean;
}

/**
 * 마우스 조작 뒤 초점 해제 판단. pointerdown 뒤에 온 change·click이면 해제, pointerdown 없이 온 change·click(키보드)이면 유지.
 * 초점이 range·select에 남으면 단축키 처리기가 입력 요소로 보고 B·,·.·→·Enter를 모두 무시하고,
 * 체크박스에 남으면 Space가 한 번 더 토글하기 때문이다. 키보드로 옮겨 온 초점은 그대로 둬야 키보드 조작이 이어진다.
 */
export function focusTrackStep(state: FocusTrackState, ev: FocusTrackEvent): FocusTrackResult {
  switch (ev.type) {
    case 'pointerdown':
      return { state: { armed: true, releaseOnPointerUp: ev.releaseOnPointerUp }, release: false };
    case 'keydown':
      // 포인터로 누른 뒤라도 키를 누르면 그 뒤 change·click은 키보드 조작이다
      return { state: FOCUS_TRACK_IDLE, release: false };
    case 'change':
    case 'click':
      return { state: FOCUS_TRACK_IDLE, release: state.armed };
    case 'pointerup':
      // 펼침 목록을 연 select는 포인터를 뗀 뒤에 항목을 고르므로 change까지 기다린다
      if (state.armed && !state.releaseOnPointerUp) return { state, release: false };
      return { state: FOCUS_TRACK_IDLE, release: state.armed };
  }
}

/** 이 패널이 다시 그려야 하는 알림인지. 획 진행 중 화소 알림(live)처럼 레이어와 관계없는 알림은 건너뛴다 */
export function layersPanelShouldUpdate(change: StoreChange | null): boolean {
  if (change === null) return true;
  if (change.keys.has('activeLayerId')) return true;
  if (!change.keys.has('doc')) return false;
  if (change.doc === null) return true;
  return change.doc.kinds.some((k) => k === 'layers' || k === 'replace');
}

function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return code;
}

/**
 * 버튼 툴팁에 붙일 단축키 안내(예: 'Shift+N'). 계약 DEFAULT_KEYMAP에서 찾아 표와 안내가 어긋나지 않게 한다.
 * 그 액션의 단축키가 없으면 null
 */
export function shortcutHint(type: ActionType): string | null {
  const binding = DEFAULT_KEYMAP.find((b) => b.action.type === type);
  if (binding === undefined) return null;
  const parts: string[] = [];
  if (binding.ctrl === true) parts.push('Ctrl');
  if (binding.shift === true) parts.push('Shift');
  if (binding.alt === true) parts.push('Alt');
  parts.push(keyLabel(binding.code));
  return parts.join('+');
}

/** 설명 뒤에 단축키 안내를 붙인 툴팁 문구 */
export function withShortcut(text: string, type: ActionType): string {
  const hint = shortcutHint(type);
  return hint === null ? text : `${text} (${hint})`;
}

// ─────────────────────────────────────────────────────────────
// DOM 도우미(팩토리 안에서만 부른다. 모듈 최상위에서 document를 쓰지 않아 Node 테스트에서 import할 수 있다)
// ─────────────────────────────────────────────────────────────

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className !== undefined && className !== '') el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * 마우스로 누른 버튼은 누른 뒤 포커스를 놓는다. 포커스가 남아 있으면 이어서 누른 Space(화면 이동)가
 * 그 버튼을 한 번 더 누른다. 키보드로 누른 click은 detail이 0이라 포커스를 그대로 둔다
 */
export function releaseFocusAfterMouse(b: HTMLButtonElement): void {
  b.addEventListener('click', (e) => {
    if (e.detail > 0) b.blur();
  });
}

export interface FocusReleaseOptions {
  /** 조작 확정 이벤트. 체크박스는 click, range·select는 change */
  readonly commit: 'click' | 'change';
  /**
   * pointerdown을 받을 영역. 컨트롤을 감싼 label을 넘기면 label 글자를 눌러 초점이 컨트롤로 옮겨 온 경우도 잡는다.
   * 기본은 컨트롤 자신
   */
  readonly area?: HTMLElement;
  /**
   * true면 컨트롤 자신을 누른 조작은 포인터를 떼도 초점을 두고 commit 이벤트를 기다린다.
   * select는 누르면 펼침 목록이 열리고 항목을 고르기 전에 포인터를 떼기 때문이다
   */
  readonly waitForCommitInside?: boolean;
}

/**
 * range·체크박스·select를 포인터로 조작한 뒤 초점을 푼다. 판단은 focusTrackStep이 한다.
 * range는 값이 그대로면 change가 없으므로, 포인터를 뗀 뒤에도(pointerup) 한 번 더 판단한다
 */
export function releaseFocusAfterPointer(control: HTMLElement, opts: FocusReleaseOptions): void {
  const area = opts.area ?? control;
  const doc = control.ownerDocument;
  let state = FOCUS_TRACK_IDLE;
  const step = (ev: FocusTrackEvent): void => {
    const r = focusTrackStep(state, ev);
    state = r.state;
    if (r.release) control.blur();
  };
  const onPointerUp = (): void => {
    doc.removeEventListener('pointerup', onPointerUp, true);
    doc.removeEventListener('pointercancel', onPointerUp, true);
    // 같은 입력에서 이어지는 mouseup·click·change가 먼저 처리되도록 다음 작업으로 미룬다
    setTimeout(() => step({ type: 'pointerup' }), 0);
  };
  area.addEventListener('pointerdown', (e) => {
    const inside = e.target === control;
    step({ type: 'pointerdown', releaseOnPointerUp: !(opts.waitForCommitInside === true && inside) });
    // 끌다가 컨트롤 밖에서 떼도 받도록 문서에 붙인다. 캡처 단계라 다른 처리기의 stopPropagation에 막히지 않는다
    doc.addEventListener('pointerup', onPointerUp, true);
    doc.addEventListener('pointercancel', onPointerUp, true);
  });
  control.addEventListener('keydown', () => step({ type: 'keydown' }));
  control.addEventListener(opts.commit, () => step({ type: opts.commit }));
}

/** data-action을 붙인 버튼. 자동화가 [data-action="…"]으로 찾는다 */
export function actionButton(label: string, actionType: ActionType, title: string, className: string = UI_CLASSES.button): HTMLButtonElement {
  const b = h('button', className, label);
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.setAttribute(UI_DATA_ATTRS.action, actionType);
  releaseFocusAfterMouse(b);
  return b;
}

/** 패널은 CoreAction만 보내므로 결과는 동기로 돌아온다. 결과 알림은 액션 처리기가 상태 표시줄로 보낸다 */
export function send(ctx: PanelContext, action: CoreAction | null): void {
  if (action === null) return;
  void ctx.dispatch(action);
}

// ─────────────────────────────────────────────────────────────
// 패널
// ─────────────────────────────────────────────────────────────

interface RowRefs {
  readonly row: HTMLDivElement;
  readonly visible: HTMLInputElement;
  readonly name: HTMLSpanElement;
  readonly badge: HTMLSpanElement;
}

interface NameEdit {
  readonly id: LayerId;
  readonly input: HTMLInputElement;
}

export const createLayersPanel: PanelFactory = (ctx: PanelContext): Panel => {
  const root = h('section', `${UI_CLASSES.panel} pxe-layers-panel`);
  root.setAttribute('aria-label', '레이어');

  const title = h('div', UI_CLASSES.panelTitle, '레이어');

  const list = h('div', 'pxe-layer-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '레이어 목록(맨 위 레이어가 먼저)');

  const opacityRow = h('div', `${UI_CLASSES.row} pxe-layer-opacity`);
  // 계약에 없는 요소 id를 만들지 않으려고 label로 감싸 이름을 잇는다
  const opacityLabel = h('label', 'pxe-layer-opacity-label');
  const opacityText = h('span', 'pxe-layer-opacity-text', '불투명도');
  const opacity = h('input', 'pxe-layer-opacity-range');
  opacity.type = 'range';
  opacity.min = '0';
  opacity.max = '100';
  opacity.step = '1';
  opacity.setAttribute(UI_DATA_ATTRS.action, 'layer.setProps');
  opacity.setAttribute('aria-label', '활성 레이어 불투명도(%)');
  const opacityValue = h('output', 'pxe-layer-opacity-value', '100%');
  opacityLabel.append(opacityText, opacity);
  opacityRow.append(opacityLabel, opacityValue);

  const buttonRow = h('div', `${UI_CLASSES.row} pxe-layer-buttons`);
  const addBtn = actionButton('추가', 'layer.add', withShortcut('활성 레이어 위에 새 레이어 추가', 'layer.add'));
  const removeBtn = actionButton('삭제', 'layer.remove', '활성 레이어 삭제');
  const upBtn = actionButton('위로', 'layer.move', '활성 레이어를 한 칸 위로');
  const downBtn = actionButton('아래로', 'layer.move', '활성 레이어를 한 칸 아래로');
  buttonRow.append(addBtn, removeBtn, upBtn, downBtn);

  root.append(title, list, opacityRow, buttonRow);

  const rows = new Map<LayerId, RowRefs>();
  let editing: NameEdit | null = null;

  function current(): EditorState {
    return ctx.store.getState();
  }

  function findLayer(id: LayerId): Layer | undefined {
    return current().doc.layers.find((l) => l.id === id);
  }

  function selectLayer(id: LayerId): void {
    // 이미 활성인 행을 다시 눌러도(더블클릭의 두 번째 클릭 등) 액션을 보내지 않는다
    if (current().activeLayerId === id) return;
    send(ctx, { type: 'layer.select', layerId: id });
  }

  function endEditing(intent: 'commit' | 'cancel'): void {
    const edit = editing;
    if (edit === null) return;
    // 먼저 비워 둔다. 입력칸을 떼어 낼 때 blur가 다시 들어와도 한 번만 처리하고, Esc 뒤 blur가 확정하지 않게 한다
    editing = null;
    const text = edit.input.value;
    edit.input.remove();
    const refs = rows.get(edit.id);
    if (refs !== undefined) refs.name.hidden = false;
    if (intent === 'commit') {
      const layer = findLayer(edit.id);
      if (layer !== undefined) send(ctx, renameAction(layer, text));
    }
  }

  function startEditing(id: LayerId): void {
    if (editing !== null) endEditing('commit');
    const refs = rows.get(id);
    const layer = findLayer(id);
    if (refs === undefined || layer === undefined) return;

    const input = h('input', `${UI_CLASSES.input} pxe-layer-name-input`);
    input.type = 'text';
    input.value = layer.name;
    input.setAttribute('aria-label', '레이어 이름');
    input.addEventListener('keydown', (e) => {
      const intent = editKeyIntent(e);
      if (intent === null) return;
      // 입력칸에서 처리한 Enter·Esc가 단축키(재생·선택 해제)로 번지지 않게 막는다
      e.preventDefault();
      e.stopPropagation();
      endEditing(intent);
    });
    // 다른 곳을 누르면 확정한다(Esc로 취소한 뒤에는 editing이 비어 있어 아무것도 하지 않는다)
    input.addEventListener('blur', () => endEditing('commit'));
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());

    editing = { id, input };
    refs.name.hidden = true;
    refs.name.after(input);
    input.focus();
    input.select();
  }

  function makeRow(id: LayerId): RowRefs {
    const row = h('div', 'pxe-layer-row');
    row.setAttribute('role', 'option');
    row.setAttribute(UI_DATA_ATTRS.layerId, id);

    const visible = h('input', 'pxe-layer-visible');
    visible.type = 'checkbox';
    visible.setAttribute(UI_DATA_ATTRS.action, 'layer.setProps');
    // 보이기 전환은 행 선택과 별개다(Aseprite와 같다)
    visible.addEventListener('click', (e) => e.stopPropagation());
    visible.addEventListener('dblclick', (e) => e.stopPropagation());
    visible.addEventListener('change', () => {
      send(ctx, visibilityAction(id, visible.checked));
      // 액션이 상태를 바꾸지 않았으면 브라우저가 바꿔 둔 체크 표시를 상태에 맞춰 되돌린다
      render(current());
    });
    // 마우스로 누른 뒤 초점이 남으면 이어서 누른 Space(화면 이동)가 보이기를 다시 바꾼다
    releaseFocusAfterPointer(visible, { commit: 'click' });

    const name = h('span', 'pxe-layer-name');
    name.title = '더블클릭해 이름 바꾸기';
    name.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startEditing(id);
    });

    const badge = h('span', 'pxe-layer-badge');
    badge.hidden = true;

    row.append(visible, name, badge);
    row.addEventListener('click', () => {
      if (editing !== null && editing.id === id) return;
      selectLayer(id);
    });
    return { row, visible, name, badge };
  }

  function render(state: EditorState): void {
    const doc = state.doc;
    // 편집 중인 레이어가 사라졌으면(문서 교체 등) 입력을 버린다
    if (editing !== null) {
      const editId = editing.id;
      if (!doc.layers.some((l) => l.id === editId)) endEditing('cancel');
    }

    const ordered = layerRowsTopDown(doc);
    const seen = new Set<LayerId>();
    ordered.forEach((layer, i) => {
      let refs = rows.get(layer.id);
      if (refs === undefined) {
        refs = makeRow(layer.id);
        rows.set(layer.id, refs);
      }
      seen.add(layer.id);

      const active = layer.id === state.activeLayerId;
      refs.row.classList.toggle(UI_CLASSES.active, active);
      refs.row.setAttribute('aria-selected', active ? 'true' : 'false');
      refs.row.classList.toggle('pxe-layer-hidden', !layer.visible);
      refs.visible.checked = layer.visible;
      refs.visible.setAttribute('aria-label', `${layer.name} 보이기`);
      refs.visible.title = layer.visible ? '보이는 중(누르면 숨김)' : '숨김(누르면 보이기)';
      if (refs.name.textContent !== layer.name) refs.name.textContent = layer.name;
      const pct = opacityToPercent(layer.opacity);
      refs.badge.hidden = pct >= 100;
      refs.badge.textContent = `${pct}%`;

      // 순서가 다른 자리만 옮긴다. 제자리 행을 다시 붙이면 포커스가 풀린다
      const at = list.children.item(i);
      if (at !== refs.row) list.insertBefore(refs.row, at);
    });
    for (const [id, refs] of rows) {
      if (!seen.has(id)) {
        refs.row.remove();
        rows.delete(id);
      }
    }

    const activeLayer = doc.layers.find((l) => l.id === state.activeLayerId);
    const pct = activeLayer === undefined ? 100 : opacityToPercent(activeLayer.opacity);
    opacity.value = String(pct);
    opacity.disabled = activeLayer === undefined;
    opacityValue.textContent = `${pct}%`;

    const btn = layerButtonStates(doc, state.activeLayerId);
    removeBtn.disabled = !btn.canRemove;
    upBtn.disabled = !btn.canMoveUp;
    downBtn.disabled = !btn.canMoveDown;
  }

  opacity.addEventListener('input', () => {
    // 끄는 동안에는 숫자만 바꾸고, 놓았을 때(change) 한 번만 기록해 실행 취소가 한 단계가 되게 한다
    opacityValue.textContent = `${opacity.value}%`;
  });
  opacity.addEventListener('change', () => {
    send(ctx, opacityAction(current().activeLayerId, Number(opacity.value)));
    render(current());
  });
  // 끌어 놓은 뒤 초점이 남으면 →가 다음 프레임 대신 불투명도를 1%씩 바꾸고 실행 취소 기록을 쌓는다.
  // label 글자('불투명도')를 눌러 초점이 옮겨 온 경우도 잡도록 label을 영역으로 넘긴다
  releaseFocusAfterPointer(opacity, { commit: 'change', area: opacityLabel });

  addBtn.addEventListener('click', () => send(ctx, { type: 'layer.add' }));
  removeBtn.addEventListener('click', () => send(ctx, { type: 'layer.remove' }));
  upBtn.addEventListener('click', () => {
    const s = current();
    send(ctx, layerMoveAction(s.doc, s.activeLayerId, 'up'));
  });
  downBtn.addEventListener('click', () => {
    const s = current();
    send(ctx, layerMoveAction(s.doc, s.activeLayerId, 'down'));
  });

  return {
    el: root,
    update(state: EditorState, change: StoreChange | null): void {
      if (!layersPanelShouldUpdate(change)) return;
      render(state);
    },
    destroy(): void {
      if (editing !== null) {
        editing.input.remove();
        editing = null;
      }
      rows.clear();
      root.remove();
    },
  };
};
