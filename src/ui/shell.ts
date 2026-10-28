// 화면 틀(영역 배치·공통 테마 변수)과 메뉴 막대.
// 공통 스타일 이름은 계약 ui/types.ts의 UI_THEME_VARS·UI_CLASSES가 정하고, 모양은 shell.css가 정한다.
// 모듈 최상위에서 document·window에 접근하지 않는다(Node 테스트에서 이 파일을 import하기 위해서다).
import './shell.css';
import { ZOOM_LEVELS } from '../core/types';
import type { Action, ActionType, EditorState, History, StoreChange } from '../core/types';
import { DEFAULT_KEYMAP, UI_CLASSES, UI_DATA_ATTRS, UI_REGION_IDS, UI_THEME_VARS } from './types';
import type { Dispatch, KeyBinding, Panel, PanelContext, PanelFactory, ShellApi, ShellRegions } from './types';

/** 화면 틀 grid를 거는 root 클래스(shell.css) */
export const SHELL_CLASS = 'pxe-shell';

// ─────────────────────────────────────────────────────────────
// 패널 공통 도우미(toolbar.ts·statusbar.ts도 쓴다)
// ─────────────────────────────────────────────────────────────

/**
 * 액션을 보내고, 처리 중 예외(동기 throw 또는 Promise 거부)는 오류 알림으로 바꾼다.
 * 버튼 클릭 처리기에서 잡지 않은 Promise 거부가 콘솔 오류로 남지 않게 하기 위해서다.
 */
export function runAction(dispatch: Dispatch, action: Action): void {
  const report = (err: unknown): void => {
    const text = err instanceof Error ? err.message : String(err);
    try {
      const r = dispatch({ type: 'notice.show', level: 'error', text: `작업을 처리하지 못했습니다: ${text}` });
      if (r instanceof Promise) r.catch(() => undefined);
    } catch {
      // 알림까지 실패하면 더 알릴 곳이 없다
    }
  };
  try {
    const result = dispatch(action);
    if (result instanceof Promise) result.catch(report);
  } catch (err) {
    report(err);
  }
}

export interface ButtonSpec {
  readonly label: string;
  readonly title?: string;
  /** 글자 하나짜리 작은 버튼이면 true(UI_CLASSES.iconButton) */
  readonly icon?: boolean;
  /** 보이는 글자가 기호뿐일 때 읽어 줄 이름 */
  readonly ariaLabel?: string;
}

export function makeButton(doc: Document, spec: ButtonSpec): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = spec.icon === true ? UI_CLASSES.iconButton : UI_CLASSES.button;
  b.textContent = spec.label;
  if (spec.title !== undefined) b.title = spec.title;
  if (spec.ariaLabel !== undefined) b.setAttribute('aria-label', spec.ariaLabel);
  return b;
}

/** 켜짐·꺼짐 표시: aria-pressed와 UI_CLASSES.active를 함께 바꾼다 */
export function setPressed(el: HTMLElement, pressed: boolean): void {
  el.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  el.classList.toggle(UI_CLASSES.active, pressed);
}

/** 값이 바뀔 때만 글자를 쓴다(hover처럼 자주 오는 알림에서 DOM 쓰기를 줄인다) */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** change가 null(처음 그리기)이거나, live가 아닌 알림이고 keys 중 하나라도 바뀌었으면 true */
export function isRelevant(change: StoreChange | null, keys: readonly (keyof EditorState)[]): boolean {
  if (change === null) return true;
  // live 알림은 진행 중 획의 화소만 바뀐 것이라 패널 글자에는 영향이 없다
  if (change.live) return false;
  return keys.some((k) => change.keys.has(k));
}

// ─────────────────────────────────────────────────────────────
// 화면 틀
// ─────────────────────────────────────────────────────────────

function applyThemeVars(doc: Document): void {
  // 대화상자는 document.body에 붙으므로 #app이 아니라 문서 루트에 지정한다
  const style = doc.documentElement.style;
  for (const [name, value] of Object.entries(UI_THEME_VARS)) style.setProperty(name, value);
}

function region(doc: Document, tag: string, id: string, ariaLabel: string | null): HTMLElement {
  const el = doc.createElement(tag);
  el.id = id;
  if (ariaLabel !== null) el.setAttribute('aria-label', ariaLabel);
  return el;
}

function mount(root: HTMLElement): ShellRegions {
  const doc = root.ownerDocument;
  applyThemeVars(doc);
  root.replaceChildren();
  root.classList.add(SHELL_CLASS);

  const banner = region(doc, 'div', UI_REGION_IDS.banner, '알림 배너');
  banner.hidden = true;
  const menubar = region(doc, 'header', UI_REGION_IDS.menubar, null);
  const toolbar = region(doc, 'aside', UI_REGION_IDS.toolbar, '도구 상자');
  const canvasHost = region(doc, 'main', UI_REGION_IDS.canvasHost, '편집 캔버스');
  const side = region(doc, 'aside', UI_REGION_IDS.side, '패널');
  const timeline = region(doc, 'section', UI_REGION_IDS.timeline, '타임라인');
  const statusbar = region(doc, 'footer', UI_REGION_IDS.statusbar, null);

  root.append(banner, menubar, toolbar, canvasHost, side, timeline, statusbar);
  return { banner, menubar, toolbar, canvasHost, side, timeline, statusbar };
}

export const shellApi: ShellApi = { mount };

// ─────────────────────────────────────────────────────────────
// 메뉴 막대
// ─────────────────────────────────────────────────────────────

export interface MenuItemDef {
  readonly action: Action;
  /** 버튼에 보이는 글자 */
  readonly label: string;
  /** 툴팁 앞부분. 단축키가 있으면 뒤에 ' (Ctrl+S)'처럼 붙인다 */
  readonly title: string;
  readonly icon: boolean;
}

/** 메뉴 막대 버튼 묶음(묶음 사이에 구분선). 줌 표시는 view.zoomOut 버튼 바로 뒤에 넣는다 */
export const MENU_GROUPS: readonly (readonly MenuItemDef[])[] = [
  [
    { action: { type: 'file.new' }, label: '새 문서', title: '새 문서', icon: false },
    { action: { type: 'file.open' }, label: '열기', title: '프로젝트 열기', icon: false },
    { action: { type: 'file.save' }, label: '저장', title: '프로젝트 저장', icon: false },
    { action: { type: 'file.exportPng' }, label: 'PNG 내보내기', title: 'PNG 내보내기', icon: false },
    { action: { type: 'file.exportSheet' }, label: '시트 내보내기', title: '스프라이트 시트(PNG·JSON) 내보내기', icon: false },
  ],
  [
    { action: { type: 'edit.undo' }, label: '실행 취소', title: '실행 취소', icon: false },
    { action: { type: 'edit.redo' }, label: '다시 실행', title: '다시 실행', icon: false },
  ],
  [
    { action: { type: 'view.toggleGrid' }, label: '격자', title: '격자 보이기·숨기기', icon: false },
    { action: { type: 'view.zoomOut' }, label: '−', title: '축소', icon: true },
    { action: { type: 'view.zoomIn' }, label: '+', title: '확대', icon: true },
  ],
];

export interface MenuItemState {
  readonly disabled: boolean;
  /** 켜고 끄는 버튼이면 현재 켜짐 여부, 아니면 null */
  readonly pressed: boolean | null;
}

/** 버튼의 사용 가능 여부와 켜짐 상태(순수 함수) */
export function menuItemState(
  type: ActionType,
  state: EditorState,
  history: Pick<History, 'canUndo' | 'canRedo'>,
): MenuItemState {
  const zoom = state.view.zoom;
  switch (type) {
    case 'edit.undo':
      return { disabled: !history.canUndo(), pressed: null };
    case 'edit.redo':
      return { disabled: !history.canRedo(), pressed: null };
    case 'view.zoomOut':
      return { disabled: zoom <= ZOOM_LEVELS[0], pressed: null };
    case 'view.zoomIn':
      return { disabled: zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1], pressed: null };
    case 'view.toggleGrid':
      return { disabled: false, pressed: state.view.showGrid };
    default:
      return { disabled: false, pressed: null };
  }
}

/** 메뉴 막대에 보이는 문서 이름. 저장하지 않은 변경이 있으면 끝에 '*' */
export function documentTitle(state: EditorState): string {
  return state.dirty ? `${state.doc.name}*` : state.doc.name;
}

export function zoomLabel(zoom: number): string {
  return `${zoom}x`;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  Equal: '+',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Quote: "'",
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
};

function keyName(code: string): string {
  const named = KEY_NAMES[code];
  if (named !== undefined) return named;
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  return m ? m[1] : code;
}

/** 단축키 표에서 type의 첫 항목을 'Ctrl+Shift+Z' 형식으로. macOS면 Cmd·Option으로 적는다. 없으면 null */
export function shortcutText(type: ActionType, keymap: readonly KeyBinding[], mac: boolean): string | null {
  const b = keymap.find((k) => k.action.type === type);
  if (b === undefined) return null;
  const parts: string[] = [];
  if (b.ctrl === true) parts.push(mac ? 'Cmd' : 'Ctrl');
  if (b.shift === true) parts.push('Shift');
  if (b.alt === true) parts.push(mac ? 'Option' : 'Alt');
  parts.push(keyName(b.code));
  return parts.join('+');
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

const MENUBAR_KEYS: readonly (keyof EditorState)[] = ['doc', 'revision', 'dirty', 'view'];

export const createMenubar: PanelFactory = (ctx: PanelContext): Panel => {
  const doc = document;
  const mac = isMacPlatform();
  const ac = new AbortController();

  const el = doc.createElement('div');
  el.className = 'pxe-menu';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', '메뉴');

  const buttons: { readonly type: ActionType; readonly el: HTMLButtonElement }[] = [];
  const zoomEl = doc.createElement('span');
  zoomEl.className = 'pxe-menu-zoom';
  zoomEl.title = '현재 줌 배율';

  MENU_GROUPS.forEach((group, gi) => {
    if (gi > 0) {
      const sep = doc.createElement('span');
      sep.className = 'pxe-menu-sep';
      sep.setAttribute('role', 'separator');
      el.append(sep);
    }
    const groupEl = doc.createElement('div');
    groupEl.className = 'pxe-menu-group';
    for (const item of group) {
      const key = shortcutText(item.action.type, DEFAULT_KEYMAP, mac);
      const btn = makeButton(doc, {
        label: item.label,
        title: key === null ? item.title : `${item.title} (${key})`,
        icon: item.icon,
        ariaLabel: item.icon ? item.title : undefined,
      });
      btn.setAttribute(UI_DATA_ATTRS.action, item.action.type);
      const action = item.action;
      btn.addEventListener('click', () => runAction(ctx.dispatch, action), { signal: ac.signal });
      buttons.push({ type: action.type, el: btn });
      groupEl.append(btn);
      if (action.type === 'view.zoomOut') groupEl.append(zoomEl);
    }
    el.append(groupEl);
  });

  const docEl = doc.createElement('div');
  docEl.className = 'pxe-menu-doc';
  const nameEl = doc.createElement('span');
  nameEl.className = 'pxe-menu-doc-name';
  const dirtyEl = doc.createElement('span');
  dirtyEl.className = 'pxe-menu-dirty';
  docEl.append(nameEl, dirtyEl);
  el.append(docEl);

  return {
    el,
    update(state: EditorState, change: StoreChange | null): void {
      if (!isRelevant(change, MENUBAR_KEYS)) return;
      // replaceDocument 뒤에는 히스토리 객체가 바뀌므로 매번 getter로 읽는다
      const history = ctx.store.history;
      for (const b of buttons) {
        const s = menuItemState(b.type, state, history);
        b.el.disabled = s.disabled;
        if (s.pressed !== null) setPressed(b.el, s.pressed);
      }
      setText(zoomEl, zoomLabel(state.view.zoom));
      setText(nameEl, state.doc.name);
      setText(dirtyEl, state.dirty ? '*' : '');
      docEl.title = state.dirty ? `${state.doc.name} (저장하지 않은 변경이 있습니다)` : state.doc.name;
    },
    destroy(): void {
      ac.abort();
      el.remove();
    },
  };
};
