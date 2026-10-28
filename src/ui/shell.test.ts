// ui-shell 항목 테스트. Vitest 환경이 node라 DOM이 없다.
// 순수 함수(statusSegments·toolOptionKeys·menuItemState 등)는 그대로 검사하고,
// 패널 팩토리는 아래 FakeDocument를 전역 document로 넣어 실행한다(패널이 쓰는 DOM 기능만 흉내 낸다).
// 같은 웨이브의 actionsApi는 쓰지 않는다. dispatch는 받은 액션을 기록하고, tool.select·toolOptions.set만
// actionsApi 대신 store.set으로 반영하는 가짜다(아키텍처 10절).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandsApi } from '../core/commands';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import type { Action, ActionResult, ActionType, EditorState, EditorStore, PixelDocument, StoreChange, ToolId } from '../core/types';
import {
  MENU_GROUPS,
  createMenubar,
  documentTitle,
  menuItemState,
  runAction,
  shellApi,
  shortcutText,
} from './shell';
import { STATUS_SEGMENT_NAMES, createStatusbar, hoverInside, noticeColor, statusSegments } from './statusbar';
import { TOOL_OPTION_ORDER, createToolbar, toolButtonModels, toolOptionKeys } from './toolbar';
import { DEFAULT_KEYMAP, UI_CLASSES, UI_DATA_ATTRS, UI_THEME_VARS } from './types';
import type { Dispatch, Panel } from './types';

// ─────────────────────────────────────────────────────────────
// 가짜 DOM
// ─────────────────────────────────────────────────────────────

type FakeListener = (e: { readonly type: string; readonly detail: number }) => void;

class FakeStyle {
  private readonly props = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
  removeProperty(name: string): string {
    const v = this.getPropertyValue(name);
    this.props.delete(name);
    return v;
  }
}

class FakeClassList {
  private readonly names = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) this.names.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.names.delete(t);
  }
  contains(token: string): boolean {
    return this.names.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.names.has(token);
    if (on) this.names.add(token);
    else this.names.delete(token);
    return on;
  }
  get value(): string {
    return [...this.names].join(' ');
  }
  set value(v: string) {
    this.names.clear();
    for (const t of v.split(/\s+/)) if (t !== '') this.names.add(t);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly classList = new FakeClassList();
  readonly style = new FakeStyle();
  id = '';
  hidden = false;
  disabled = false;
  title = '';
  type = '';
  private ownText = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners: { readonly type: string; readonly fn: FakeListener }[] = [];

  constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }
  get className(): string {
    return this.classList.value;
  }
  set className(v: string) {
    this.classList.value = v;
  }
  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.detachChildren();
    this.ownText = v;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) {
      n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.detachChildren();
    this.ownText = '';
    this.append(...nodes);
  }
  remove(): void {
    const p = this.parentNode;
    if (p === null) return;
    const i = p.children.indexOf(this);
    if (i >= 0) p.children.splice(i, 1);
    this.parentNode = null;
  }
  addEventListener(type: string, fn: FakeListener, opts?: { readonly signal?: AbortSignal }): void {
    const signal = opts?.signal;
    if (signal?.aborted === true) return;
    const entry = { type, fn };
    this.listeners.push(entry);
    signal?.addEventListener('abort', () => {
      const i = this.listeners.indexOf(entry);
      if (i >= 0) this.listeners.splice(i, 1);
    });
  }
  /** 실제 DOM처럼 disabled 버튼은 click 이벤트를 보내지 않는다 */
  click(): void {
    if (this.disabled) return;
    for (const l of this.listeners.slice()) if (l.type === 'click') l.fn({ type: 'click', detail: 1 });
  }
  private detachChildren(): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }
}

class FakeDocument {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.append(this.body);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

/** 테스트가 읽는 요소 모양. 실제 HTMLElement와 가짜 요소 모두 이 형태를 만족한다 */
interface NodeView {
  readonly children: ArrayLike<NodeView>;
  readonly textContent: string | null;
  // DOM 타입에서 hidden은 boolean | 'until-found'다
  readonly hidden?: boolean | 'until-found';
  readonly disabled?: boolean;
  readonly title?: string;
  readonly classList: { contains(token: string): boolean };
  readonly style?: { getPropertyValue(name: string): string };
  getAttribute(name: string): string | null;
  click?(): void;
}

function descendants(root: NodeView): NodeView[] {
  const out: NodeView[] = [];
  const walk = (n: NodeView): void => {
    for (const c of Array.from(n.children)) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

function withAttr(root: NodeView, name: string): NodeView[] {
  return descendants(root).filter((n) => n.getAttribute(name) !== null);
}

function one(root: NodeView, pred: (n: NodeView) => boolean, what: string): NodeView {
  const found = descendants(root).filter(pred);
  if (found.length !== 1) throw new Error(`${what}: ${found.length}개`);
  return found[0];
}

function press(n: NodeView): void {
  if (n.click === undefined) throw new Error('click이 없는 요소');
  n.click();
}

// ─────────────────────────────────────────────────────────────
// 상태·저장소 도우미
// ─────────────────────────────────────────────────────────────

/** w×h 문서에 프레임을 frames개로 늘린다. 실제 명령으로 늘려 구현과 같은 경로로 만든다 */
function docWithFrames(frames: number, width = 32, height = 32): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let i = 1; i < frames; i++) commandsApi.addFrame(doc, doc.frames.length).apply(doc);
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

function baseState(doc?: PixelDocument): EditorState {
  return storeApi.initialState(doc ?? documentApi.create({ width: 32, height: 32 }));
}

interface Harness {
  readonly store: EditorStore;
  readonly actions: Action[];
  readonly dispatch: Dispatch;
}

/** 받은 액션을 기록하는 dispatch. tool.select·toolOptions.set만 store.set으로 반영한다(actionsApi는 같은 웨이브라 쓰지 않는다) */
function harness(doc?: PixelDocument): Harness {
  const store = storeApi.create(doc ?? documentApi.create({ width: 32, height: 32 }));
  const actions: Action[] = [];
  const dispatch: Dispatch = (a: Action): ActionResult => {
    actions.push(a);
    if (a.type === 'tool.select') store.set({ tool: a.tool });
    if (a.type === 'toolOptions.set') store.set({ toolOptions: { ...store.getState().toolOptions, ...a.patch } });
    return { ok: true };
  };
  return { store, actions, dispatch };
}

/** main.ts처럼 처음 update(state, null) 후 저장소 알림마다 update를 부른다 */
function connect(panel: Panel, store: EditorStore): () => void {
  panel.update(store.getState(), null);
  return store.subscribe((c) => panel.update(store.getState(), c));
}

let fakeDoc: FakeDocument;

beforeEach(() => {
  fakeDoc = new FakeDocument();
  vi.stubGlobal('document', fakeDoc);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ─────────────────────────────────────────────────────────────
// 상태 표시줄
// ─────────────────────────────────────────────────────────────

describe('statusSegments', () => {
  it("statusSegments는 hover (12,7)이면 좌표 칸에 '12, 7'을, hover가 null이면 '-'를 넣고, zoom 8이면 '8x', 6프레임 중 activeFrame 2면 '3/6', 선택 영역 {w:10,h:8}이면 '10×8'을 넣는다", () => {
    const base = baseState(docWithFrames(6));
    expect(base.view.zoom).toBe(8);
    const s: EditorState = { ...base, hover: { x: 12, y: 7 }, activeFrame: 2, selection: { x: 3, y: 4, w: 10, h: 8 } };
    expect(statusSegments(s)).toEqual(['펜', '12, 7', '8x', '레이어 1', '3/6', '10×8', '']);

    const none: EditorState = { ...s, hover: null, selection: null };
    expect(statusSegments(none)).toEqual(['펜', '-', '8x', '레이어 1', '3/6', '-', '']);
  });

  it('도구 라벨·줌·알림·레이어 이름을 상태에서 그대로 옮긴다', () => {
    const base = baseState();
    const s: EditorState = {
      ...base,
      tool: 'ellipse',
      view: { ...base.view, zoom: 64 },
      notice: { level: 'warn', text: '외곽선 3화소가 캔버스 밖으로 잘렸습니다', seq: 4 },
    };
    expect(statusSegments(s)).toEqual(['타원', '-', '64x', '레이어 1', '1/1', '-', '외곽선 3화소가 캔버스 밖으로 잘렸습니다']);

    // 레이어 두 개 중 아래 레이어가 활성이면 그 이름
    const doc = documentApi.create({ width: 8, height: 8 });
    commandsApi.addLayer(doc, 1, '외곽선').apply(doc);
    const two: EditorState = { ...baseState(doc), activeLayerId: 'l1' };
    expect(statusSegments(two)[3]).toBe('레이어 1');
    expect(statusSegments({ ...two, activeLayerId: 'l2' })[3]).toBe('외곽선');
  });

  it("1×1 문서·프레임 1개·zoom 1에서 '1/1'과 '1x'이고, 문서 밖 hover도 좌표를 그대로 보이되 hoverInside는 false다", () => {
    const base = baseState(documentApi.create({ width: 1, height: 1 }));
    const s: EditorState = { ...base, view: { ...base.view, zoom: 1 }, hover: { x: 0, y: 0 } };
    expect(statusSegments(s)).toEqual(['펜', '0, 0', '1x', '레이어 1', '1/1', '-', '']);
    expect(hoverInside(s)).toBe(true);

    const outside: EditorState = { ...s, hover: { x: -1, y: 1 } };
    expect(statusSegments(outside)[1]).toBe('-1, 1');
    expect(hoverInside(outside)).toBe(false);
    expect(hoverInside({ ...s, hover: { x: 1, y: 0 } })).toBe(false);
    expect(hoverInside({ ...s, hover: null })).toBe(false);
  });

  it('알림 글자색은 info var(--pxe-text), warn var(--pxe-warn), error var(--pxe-danger)다', () => {
    expect(noticeColor('info')).toBe('var(--pxe-text)');
    expect(noticeColor('warn')).toBe('var(--pxe-warn)');
    expect(noticeColor('error')).toBe('var(--pxe-danger)');
  });
});

describe('상태 표시줄 패널', () => {
  it('(브라우저) 상태 표시줄에 현재 도구, 커서 화소 좌표, 줌, 레이어, 프레임이 보인다 — 가짜 DOM으로 칸 글자 확인', () => {
    const h = harness(docWithFrames(3));
    const panel = createStatusbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const texts = (): (string | null)[] => Array.from(panel.el.children).map((c) => c.textContent);
    expect(texts()).toEqual(['펜', '-', '8x', '레이어 1', '1/3', '-', '']);
    const view: NodeView = panel.el;
    expect(Array.from(view.children).map((c) => c.title)).toEqual(STATUS_SEGMENT_NAMES);

    h.store.set({ hover: { x: 12, y: 7 }, activeFrame: 1, tool: 'fill' });
    expect(texts()).toEqual(['채우기', '12, 7', '8x', '레이어 1', '2/3', '-', '']);

    h.store.set({ view: { ...h.store.getState().view, zoom: 16 }, selection: { x: 0, y: 0, w: 10, h: 8 } });
    expect(texts()).toEqual(['채우기', '12, 7', '16x', '레이어 1', '2/3', '10×8', '']);
  });

  it('알림 칸은 level에 맞는 글자색을 쓰고, 알림이 없어지면 색 지정을 지운다', () => {
    const h = harness();
    const panel = createStatusbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const noticeEl = one(panel.el, (n) => n.classList.contains('pxe-status-notice'), '알림 칸');
    expect(noticeEl.getAttribute('aria-live')).toBe('polite');

    h.store.set({ notice: { level: 'warn', text: '숨긴 레이어에는 그릴 수 없습니다', seq: 1 } });
    expect(noticeEl.textContent).toBe('숨긴 레이어에는 그릴 수 없습니다');
    expect(noticeEl.style?.getPropertyValue('color')).toBe('var(--pxe-warn)');

    h.store.set({ notice: { level: 'error', text: '열 수 없는 파일입니다', seq: 2 } });
    expect(noticeEl.style?.getPropertyValue('color')).toBe('var(--pxe-danger)');

    h.store.set({ notice: { level: 'info', text: '저장했습니다', seq: 3 } });
    expect(noticeEl.style?.getPropertyValue('color')).toBe('var(--pxe-text)');

    h.store.set({ notice: null });
    expect(noticeEl.textContent).toBe('');
    expect(noticeEl.style?.getPropertyValue('color')).toBe('');
  });

  it('캔버스 위지만 문서 밖 화소를 가리키면 좌표 칸에 pxe-status-outside를 붙인다', () => {
    const h = harness(documentApi.create({ width: 4, height: 4 }));
    const panel = createStatusbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const coord = one(panel.el, (n) => n.classList.contains('pxe-status-coord'), '좌표 칸');
    h.store.set({ hover: { x: 4, y: 0 } });
    expect(coord.textContent).toBe('4, 0');
    expect(coord.classList.contains('pxe-status-outside')).toBe(true);
    h.store.set({ hover: { x: 3, y: 3 } });
    expect(coord.classList.contains('pxe-status-outside')).toBe(false);
  });

  it('update는 관계없는 키나 live 알림이면 아무것도 바꾸지 않는다', () => {
    const h = harness();
    const panel = createStatusbar({ store: h.store, dispatch: h.dispatch });
    panel.update(h.store.getState(), null);
    const coord = one(panel.el, (n) => n.classList.contains('pxe-status-coord'), '좌표 칸');
    const moved: EditorState = { ...h.store.getState(), hover: { x: 5, y: 6 } };

    const unrelated: StoreChange = { keys: new Set<keyof EditorState>(['primary', 'onion']), doc: null, live: false };
    panel.update(moved, unrelated);
    expect(coord.textContent).toBe('-');

    const live: StoreChange = { keys: new Set<keyof EditorState>(['doc']), doc: { kinds: ['pixels'] }, live: true };
    panel.update(moved, live);
    expect(coord.textContent).toBe('-');

    panel.update(moved, { keys: new Set<keyof EditorState>(['hover']), doc: null, live: false });
    expect(coord.textContent).toBe('5, 6');
  });

  it('칸 이름은 [도구, 커서 좌표, 줌, 레이어, 프레임, 선택 영역, 알림] 순서다', () => {
    expect(STATUS_SEGMENT_NAMES).toEqual(['도구', '커서 좌표', '줌', '레이어', '프레임', '선택 영역', '알림']);
  });
});

// ─────────────────────────────────────────────────────────────
// 툴바
// ─────────────────────────────────────────────────────────────

describe('toolOptionKeys', () => {
  it("toolOptionKeys('pen')은 brushSize·pixelPerfect·symmetry, 'fill'은 fillMode, 'rect'와 'ellipse'는 brushSize·shapeFilled·symmetry, 'eyedropper'는 빈 목록이다", () => {
    expect(toolOptionKeys('pen')).toEqual(['brushSize', 'pixelPerfect', 'symmetry']);
    expect(toolOptionKeys('fill')).toEqual(['fillMode']);
    expect(toolOptionKeys('rect')).toEqual(['brushSize', 'shapeFilled', 'symmetry']);
    expect(toolOptionKeys('ellipse')).toEqual(['brushSize', 'shapeFilled', 'symmetry']);
    expect(toolOptionKeys('eyedropper')).toEqual([]);
  });

  it('나머지 도구: 지우개는 펜과 같고, 직선은 brushSize·symmetry, 사각 선택·이동은 빈 목록이다', () => {
    expect(toolOptionKeys('eraser')).toEqual(['brushSize', 'pixelPerfect', 'symmetry']);
    expect(toolOptionKeys('line')).toEqual(['brushSize', 'symmetry']);
    expect(toolOptionKeys('select')).toEqual([]);
    expect(toolOptionKeys('move')).toEqual([]);
  });

  it('모든 도구의 옵션 목록은 TOOL_OPTION_ORDER 순서를 따른다', () => {
    expect(TOOL_OPTION_ORDER).toEqual(['brushSize', 'pixelPerfect', 'fillMode', 'shapeFilled', 'symmetry']);
    const tools: ToolId[] = ['pen', 'eraser', 'fill', 'eyedropper', 'line', 'rect', 'ellipse', 'select', 'move'];
    for (const t of tools) {
      const keys = toolOptionKeys(t);
      const ordered = TOOL_OPTION_ORDER.filter((k) => keys.includes(k));
      expect(keys).toEqual(ordered);
    }
  });
});

describe('툴바 패널', () => {
  it('도구 버튼 모델은 TOOL_IDS 순서이고 title은 {라벨} ({키})다', () => {
    const models = toolButtonModels('rect');
    expect(models.map((m) => m.tool)).toEqual(['pen', 'eraser', 'fill', 'eyedropper', 'line', 'rect', 'ellipse', 'select', 'move']);
    expect(models.map((m) => m.title)).toEqual([
      '펜 (B)',
      '지우개 (E)',
      '채우기 (G)',
      '스포이트 (I)',
      '직선 (L)',
      '사각형 (U)',
      '타원 (Shift+U)',
      '사각 선택 (M)',
      '이동 (V)',
    ]);
    expect(models.filter((m) => m.pressed).map((m) => m.tool)).toEqual(['rect']);
  });

  it('(브라우저) TOOL_IDS의 모든 도구에 data-tool 버튼이 있고 누르면 state.tool이 바뀌며 aria-pressed가 갱신된다 — 가짜 DOM으로 확인', () => {
    const h = harness();
    const panel = createToolbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const buttons = withAttr(panel.el, UI_DATA_ATTRS.tool);
    expect(buttons.map((b) => b.getAttribute(UI_DATA_ATTRS.tool))).toEqual([
      'pen',
      'eraser',
      'fill',
      'eyedropper',
      'line',
      'rect',
      'ellipse',
      'select',
      'move',
    ]);
    expect(buttons.map((b) => b.title)).toEqual(toolButtonModels('pen').map((m) => m.title));

    const pressedTools = (): (string | null)[] =>
      buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute(UI_DATA_ATTRS.tool));
    expect(pressedTools()).toEqual(['pen']);

    for (const b of [...buttons].reverse()) {
      const tool = b.getAttribute(UI_DATA_ATTRS.tool);
      press(b);
      expect(h.actions[h.actions.length - 1]).toEqual({ type: 'tool.select', tool });
      expect(h.store.getState().tool).toBe(tool);
      expect(pressedTools()).toEqual([tool]);
      expect(b.classList.contains(UI_CLASSES.active)).toBe(true);
      expect(buttons.filter((x) => x.classList.contains(UI_CLASSES.active))).toHaveLength(1);
    }
  });

  it('현재 도구의 옵션 묶음만 보이고, 옵션이 없는 도구는 옵션 없음 문구를 보인다', () => {
    const h = harness();
    const panel = createToolbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const groups = withAttr(panel.el, 'data-option');
    const shown = (): (string | null)[] => groups.filter((g) => g.hidden !== true).map((g) => g.getAttribute('data-option'));
    const empty = one(panel.el, (n) => n.textContent === '옵션 없음', '옵션 없음 문구');

    expect(shown()).toEqual(['brushSize', 'pixelPerfect', 'symmetry']);
    expect(empty.hidden).toBe(true);
    h.store.set({ tool: 'fill' });
    expect(shown()).toEqual(['fillMode']);
    h.store.set({ tool: 'ellipse' });
    expect(shown()).toEqual(['brushSize', 'shapeFilled', 'symmetry']);
    h.store.set({ tool: 'eyedropper' });
    expect(shown()).toEqual([]);
    expect(empty.hidden).toBe(false);
  });

  it('옵션 변경은 toolOptions.set을 dispatch하고 눌린 표시가 새 값을 따른다', () => {
    const h = harness();
    const panel = createToolbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const optionButton = (key: string, value: string | null): NodeView =>
      one(
        panel.el,
        (n) =>
          n.click !== undefined &&
          n.getAttribute('data-value') === value &&
          descendants(panel.el).some((g) => g.getAttribute('data-option') === key && descendants(g).includes(n)),
        `${key} 버튼`,
      );

    const size3 = optionButton('brushSize', '3');
    press(size3);
    expect(h.actions[h.actions.length - 1]).toEqual({ type: 'toolOptions.set', patch: { brushSize: 3 } });
    expect(size3.getAttribute('aria-pressed')).toBe('true');
    expect(optionButton('brushSize', '1').getAttribute('aria-pressed')).toBe('false');

    // 픽셀 퍼펙트는 기본 켬이라 누르면 끈다
    const pp = optionButton('pixelPerfect', null);
    expect(pp.getAttribute('aria-pressed')).toBe('true');
    press(pp);
    expect(h.actions[h.actions.length - 1]).toEqual({ type: 'toolOptions.set', patch: { pixelPerfect: false } });
    expect(pp.getAttribute('aria-pressed')).toBe('false');

    const sym = optionButton('symmetry', null);
    press(sym);
    expect(h.actions[h.actions.length - 1]).toEqual({ type: 'toolOptions.set', patch: { symmetry: true } });
    expect(sym.classList.contains(UI_CLASSES.active)).toBe(true);

    press(optionButton('shapeFilled', null));
    expect(h.actions[h.actions.length - 1]).toEqual({ type: 'toolOptions.set', patch: { shapeFilled: true } });

    const global = optionButton('fillMode', 'global');
    press(global);
    expect(h.actions[h.actions.length - 1]).toEqual({ type: 'toolOptions.set', patch: { fillMode: 'global' } });
    expect(global.getAttribute('aria-pressed')).toBe('true');
    expect(optionButton('fillMode', 'contiguous').getAttribute('aria-pressed')).toBe('false');
    expect(h.store.getState().toolOptions).toEqual({
      brushSize: 3,
      pixelPerfect: false,
      fillMode: 'global',
      shapeFilled: true,
      symmetry: true,
      symmetryAxis2: null,
    });
  });

  it('update는 tool·toolOptions가 아닌 키만 바뀐 알림을 건너뛴다', () => {
    const h = harness();
    const panel = createToolbar({ store: h.store, dispatch: h.dispatch });
    panel.update(h.store.getState(), null);
    const fillBtn = one(panel.el, (n) => n.getAttribute(UI_DATA_ATTRS.tool) === 'fill', '채우기 버튼');
    const changed: EditorState = { ...h.store.getState(), tool: 'fill' };
    panel.update(changed, { keys: new Set<keyof EditorState>(['hover', 'view']), doc: null, live: false });
    expect(fillBtn.getAttribute('aria-pressed')).toBe('false');
    panel.update(changed, { keys: new Set<keyof EditorState>(['tool']), doc: null, live: false });
    expect(fillBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('destroy 뒤에는 버튼을 눌러도 dispatch하지 않고 요소가 부모에서 빠진다', () => {
    const h = harness();
    const panel = createToolbar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const host = document.createElement('aside');
    host.append(panel.el);
    expect(host.children.length).toBe(1);
    const btn = one(panel.el, (n) => n.getAttribute(UI_DATA_ATTRS.tool) === 'move', '이동 버튼');
    panel.destroy();
    press(btn);
    expect(h.actions).toEqual([]);
    expect(host.children.length).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────
// 메뉴 막대
// ─────────────────────────────────────────────────────────────

describe('메뉴 막대', () => {
  // ActionType으로 적어 두어 Action type이 아닌 문자열이면 타입 검사가 실패한다
  const EXPECTED_ACTIONS: readonly ActionType[] = [
    'file.new',
    'file.open',
    'file.save',
    'file.exportPng',
    'file.exportSheet',
    'edit.undo',
    'edit.redo',
    'view.toggleGrid',
    'view.zoomOut',
    'view.zoomIn',
  ];

  it('(브라우저) 메뉴 막대 버튼의 data-action 값은 모두 Action type이고, 히스토리가 비어 있으면 실행 취소 버튼이 disabled다 — 가짜 DOM으로 확인', () => {
    const h = harness();
    const panel = createMenubar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const buttons = withAttr(panel.el, UI_DATA_ATTRS.action);
    expect(buttons.map((b) => b.getAttribute(UI_DATA_ATTRS.action))).toEqual(EXPECTED_ACTIONS);
    expect(MENU_GROUPS.flat().map((i) => i.action.type)).toEqual(EXPECTED_ACTIONS);

    const byAction = (t: ActionType): NodeView => one(panel.el, (n) => n.getAttribute(UI_DATA_ATTRS.action) === t, t);
    expect(h.store.history.canUndo()).toBe(false);
    expect(byAction('edit.undo').disabled).toBe(true);
    expect(byAction('edit.redo').disabled).toBe(true);

    // 문서를 바꾸면(히스토리 알림 → 저장소 알림) 실행 취소가 켜진다
    const doc = h.store.getState().doc;
    h.store.history.execute(commandsApi.addLayer(doc, 1));
    expect(byAction('edit.undo').disabled).toBe(false);
    expect(byAction('edit.redo').disabled).toBe(true);

    h.store.history.undo();
    expect(byAction('edit.undo').disabled).toBe(true);
    expect(byAction('edit.redo').disabled).toBe(false);

    // 새 문서로 바뀌면 새 히스토리를 읽어 다시 꺼진다
    h.store.history.redo();
    expect(byAction('edit.undo').disabled).toBe(false);
    h.store.replaceDocument(documentApi.create({ width: 16, height: 16 }));
    expect(byAction('edit.undo').disabled).toBe(true);
    expect(byAction('edit.redo').disabled).toBe(true);
  });

  it('버튼을 누르면 그 버튼의 액션을 dispatch한다', () => {
    const h = harness();
    const panel = createMenubar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    h.store.history.execute(commandsApi.addLayer(h.store.getState().doc, 1));
    h.store.history.undo();
    for (const b of withAttr(panel.el, UI_DATA_ATTRS.action)) press(b);
    expect(h.actions.map((a) => a.type)).toEqual(EXPECTED_ACTIONS.filter((t) => t !== 'edit.undo'));
  });

  it('줌 표시·격자 눌림·문서 이름과 저장 안 됨 표시(*)를 상태에 맞춘다', () => {
    const h = harness();
    const panel = createMenubar({ store: h.store, dispatch: h.dispatch });
    connect(panel, h.store);
    const zoom = one(panel.el, (n) => n.classList.contains('pxe-menu-zoom'), '줌 표시');
    const grid = one(panel.el, (n) => n.getAttribute(UI_DATA_ATTRS.action) === 'view.toggleGrid', '격자 버튼');
    const docName = one(panel.el, (n) => n.classList.contains('pxe-menu-doc'), '문서 이름');
    expect(zoom.textContent).toBe('8x');
    expect(grid.getAttribute('aria-pressed')).toBe('true');
    expect(docName.textContent).toBe('sprite');

    h.store.set({ view: { ...h.store.getState().view, zoom: 12, showGrid: false } });
    expect(zoom.textContent).toBe('12x');
    expect(grid.getAttribute('aria-pressed')).toBe('false');
    expect(grid.classList.contains(UI_CLASSES.active)).toBe(false);

    h.store.history.execute(commandsApi.addLayer(h.store.getState().doc, 1));
    expect(docName.textContent).toBe('sprite*');
    h.store.markSaved();
    expect(docName.textContent).toBe('sprite');
  });

  it('menuItemState: zoom 1이면 축소, zoom 64면 확대가 disabled이고 격자는 showGrid를 눌림으로 보인다', () => {
    const s = baseState();
    const empty = { canUndo: (): boolean => false, canRedo: (): boolean => false };
    const full = { canUndo: (): boolean => true, canRedo: (): boolean => true };
    const at = (zoom: number): EditorState => ({ ...s, view: { ...s.view, zoom } });
    expect(menuItemState('view.zoomOut', at(1), empty).disabled).toBe(true);
    expect(menuItemState('view.zoomIn', at(1), empty).disabled).toBe(false);
    expect(menuItemState('view.zoomIn', at(64), empty).disabled).toBe(true);
    expect(menuItemState('view.zoomOut', at(64), empty).disabled).toBe(false);
    expect(menuItemState('view.toggleGrid', s, empty)).toEqual({ disabled: false, pressed: true });
    expect(menuItemState('edit.undo', s, empty)).toEqual({ disabled: true, pressed: null });
    expect(menuItemState('edit.redo', s, full)).toEqual({ disabled: false, pressed: null });
    expect(menuItemState('file.save', s, empty)).toEqual({ disabled: false, pressed: null });
  });

  it("documentTitle은 dirty면 이름 끝에 '*'를 붙인다", () => {
    const s = baseState();
    expect(documentTitle(s)).toBe('sprite');
    expect(documentTitle({ ...s, dirty: true })).toBe('sprite*');
  });

  it('shortcutText는 단축키 표의 첫 항목을 적고, macOS면 Cmd·Option으로 적는다', () => {
    expect(shortcutText('edit.undo', DEFAULT_KEYMAP, false)).toBe('Ctrl+Z');
    expect(shortcutText('edit.undo', DEFAULT_KEYMAP, true)).toBe('Cmd+Z');
    expect(shortcutText('edit.redo', DEFAULT_KEYMAP, false)).toBe('Ctrl+Shift+Z');
    expect(shortcutText('file.save', DEFAULT_KEYMAP, false)).toBe('Ctrl+S');
    expect(shortcutText('view.zoomIn', DEFAULT_KEYMAP, false)).toBe('+');
    expect(shortcutText('view.zoomOut', DEFAULT_KEYMAP, false)).toBe('-');
    expect(shortcutText('view.toggleGrid', DEFAULT_KEYMAP, false)).toBe("Ctrl+'");
    expect(shortcutText('frame.duplicate', DEFAULT_KEYMAP, true)).toBe('Option+N');
    expect(shortcutText('file.new', DEFAULT_KEYMAP, false)).toBeNull();
  });

  it('update는 관계없는 키나 live 알림이면 건너뛴다', () => {
    const h = harness();
    const panel = createMenubar({ store: h.store, dispatch: h.dispatch });
    panel.update(h.store.getState(), null);
    const zoom = one(panel.el, (n) => n.classList.contains('pxe-menu-zoom'), '줌 표시');
    const zoomed: EditorState = { ...h.store.getState(), view: { ...h.store.getState().view, zoom: 24 } };
    panel.update(zoomed, { keys: new Set<keyof EditorState>(['hover', 'tool']), doc: null, live: false });
    expect(zoom.textContent).toBe('8x');
    panel.update(zoomed, { keys: new Set<keyof EditorState>(['doc']), doc: { kinds: ['pixels'] }, live: true });
    expect(zoom.textContent).toBe('8x');
    panel.update(zoomed, { keys: new Set<keyof EditorState>(['view']), doc: null, live: false });
    expect(zoom.textContent).toBe('24x');
  });

  it('runAction은 dispatch의 예외와 Promise 거부를 오류 알림으로 바꾼다', async () => {
    const seen: Action[] = [];
    const throwing: Dispatch = (a) => {
      seen.push(a);
      if (a.type === 'file.save') throw new Error('저장 실패');
      return { ok: true };
    };
    runAction(throwing, { type: 'file.save' });
    expect(seen).toEqual([
      { type: 'file.save' },
      { type: 'notice.show', level: 'error', text: '작업을 처리하지 못했습니다: 저장 실패' },
    ]);

    const rejecting: Dispatch = (a) => {
      seen.push(a);
      if (a.type === 'file.open') return Promise.reject(new Error('읽기 실패'));
      return { ok: true };
    };
    seen.length = 0;
    runAction(rejecting, { type: 'file.open' });
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([
      { type: 'file.open' },
      { type: 'notice.show', level: 'error', text: '작업을 처리하지 못했습니다: 읽기 실패' },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────
// 화면 틀
// ─────────────────────────────────────────────────────────────

describe('shellApi.mount', () => {
  it("(브라우저) 앱을 연 뒤 getComputedStyle(document.body).getPropertyValue('--pxe-accent').trim()이 '#08f8f8'이다 — mount가 문서 루트에 UI_THEME_VARS를 모두 지정하는지 가짜 DOM으로 확인", () => {
    const root = document.createElement('div');
    shellApi.mount(root);
    const rootStyle = document.documentElement.style;
    expect(rootStyle.getPropertyValue('--pxe-accent')).toBe('#08f8f8');
    for (const [name, value] of Object.entries(UI_THEME_VARS)) expect(rootStyle.getPropertyValue(name)).toBe(value);
    // #app(root)이 아니라 문서 루트에 지정해야 body에 붙는 대화상자에도 적용된다
    expect(root.style.getPropertyValue('--pxe-accent')).toBe('');
  });

  it('mount는 root를 비우고 UI_REGION_IDS의 영역 7개를 순서대로 만들며 배너만 숨긴다', () => {
    const root = document.createElement('div');
    root.append(document.createElement('p'));
    const r = shellApi.mount(root);
    const rootView: NodeView = root;
    const regions = [r.banner, r.menubar, r.toolbar, r.canvasHost, r.side, r.timeline, r.statusbar];
    expect(regions.map((e) => e.id)).toEqual([
      'pxe-banner',
      'pxe-menubar',
      'pxe-toolbar',
      'pxe-canvas-host',
      'pxe-side',
      'pxe-timeline',
      'pxe-statusbar',
    ]);
    const children = Array.from(rootView.children);
    expect(children).toHaveLength(7);
    children.forEach((c, i) => expect(c).toBe(regions[i]));
    expect(regions.map((e) => e.hidden)).toEqual([true, false, false, false, false, false, false]);
    expect(root.classList.contains('pxe-shell')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// shell.css 파일 검색
// ─────────────────────────────────────────────────────────────

describe('shell.css', () => {
  const css = readFileSync(fileURLToPath(new URL('./shell.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it("shell.css에서 var(--…)로 쓰는 이름은 모두 계약 UI_THEME_VARS의 키이고, shell.css에 '--pxe-'로 시작하는 변수 정의(이름: 값)가 없다(파일 검색으로 확인)", () => {
    const used = [...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    const keys = Object.keys(UI_THEME_VARS);
    expect(used.filter((name) => !keys.includes(name))).toEqual([]);
    expect(css.match(/--pxe-[A-Za-z0-9_-]*\s*:/g)).toBeNull();
    // --pxe- 밖의 사용자 정의 변수도 두지 않는다(var()로 쓰는 이름이 모두 계약 키여야 하므로)
    expect(css.match(/(^|[{;\s])--[A-Za-z0-9_-]+\s*:/g)).toBeNull();
  });

  it('shell.css에 UI_CLASSES의 모든 값(pxe-panel, pxe-panel-title, pxe-row, pxe-btn, pxe-icon-btn, pxe-input, pxe-swatch, pxe-checker, pxe-warning, is-active, is-invalid)의 클래스 선택자가 있다(파일 검색으로 확인)', () => {
    const expected = [
      'pxe-panel',
      'pxe-panel-title',
      'pxe-row',
      'pxe-btn',
      'pxe-icon-btn',
      'pxe-input',
      'pxe-swatch',
      'pxe-checker',
      'pxe-warning',
      'is-active',
      'is-invalid',
    ];
    expect(Object.values(UI_CLASSES)).toEqual(expected);
    const missing = expected.filter((cls) => !new RegExp(`\\.${cls}(?![A-Za-z0-9_-])[^{}]*\\{`).test(css));
    expect(missing).toEqual([]);
  });

  it('영역 id 선택자가 모두 있고, 캔버스 영역은 overflow hidden, 오른쪽 열은 세로 스크롤이다(파일 검색으로 확인)', () => {
    // 선택자 하나만 있는 규칙 또는 쉼표 목록의 마지막 선택자인 규칙의 본문을 모두 모은다
    const block = (selector: string): string => {
      const re = new RegExp(`(^|\\n)${selector}\\s*\\{([^}]*)\\}`, 'g');
      const bodies = [...css.matchAll(re)].map((m) => m[2]);
      if (bodies.length === 0) throw new Error(`${selector} 규칙이 없다`);
      return bodies.join('\n');
    };
    for (const id of ['pxe-banner', 'pxe-menubar', 'pxe-toolbar', 'pxe-canvas-host', 'pxe-side', 'pxe-timeline', 'pxe-statusbar']) {
      expect(block(`#${id}`)).toMatch(/grid-area:/);
    }
    expect(block('#pxe-canvas-host')).toMatch(/overflow:\s*hidden/);
    expect(block('#pxe-side')).toMatch(/overflow-y:\s*auto/);
    expect(block('body')).toMatch(/overflow:\s*hidden/);
  });
});
