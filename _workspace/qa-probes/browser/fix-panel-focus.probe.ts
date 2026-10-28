// fix-panel-focus 브라우저 확인(QA). 두 패널을 실제 actionsApi·storeApi에 연결하고,
// 계약 keymapApi.attach로 window 단축키 처리기를 붙인다. canvas-input(Space 캡처 preventDefault)은 붙이지 않는다.
// 그래서 체크박스에 초점이 남으면 Space가 다시 토글한다(패널의 초점 해제만으로 막는지 본다).
// 조작은 CDP 드라이버(fix-panel-focus.cdp.mjs)가 실제 마우스·키 입력(trusted 이벤트)으로 한다.
import '../../../src/ui/shell.css';
import { actionsApi } from '../../../src/core/actions';
import { documentApi } from '../../../src/core/document';
import { storeApi } from '../../../src/core/store';
import type { Action, CoreAction, StoreChange } from '../../../src/core/types';
import { keymapApi } from '../../../src/ui/keymap';
import { createLayersPanel } from '../../../src/ui/layers-panel';
import { createTimelinePanel } from '../../../src/ui/timeline-panel';
import { DEFAULT_KEYMAP, UI_THEME_VARS } from '../../../src/ui/types';

for (const [k, v] of Object.entries(UI_THEME_VARS)) document.documentElement.style.setProperty(k, v);

const params = new URLSearchParams(location.search);
const doc = documentApi.create({ width: 8, height: 8 });
const startOpacity = Number(params.get('opacity') ?? '1');
doc.layers[0].opacity = startOpacity;
const store = storeApi.create(doc);
const sent: string[] = [];
const dispatch = (a: Action) => {
  sent.push(JSON.stringify(a));
  return actionsApi.apply(store, a as CoreAction);
};
if (params.get('frames') === '2') {
  actionsApi.apply(store, { type: 'frame.add' });
  actionsApi.apply(store, { type: 'frame.select', index: 0 });
  store.history.clear();
}
const tool = params.get('tool');
if (tool !== null) actionsApi.apply(store, { type: 'tool.select', tool: tool as never });

const ctx = { store, dispatch };
const layers = createLayersPanel(ctx);
const timeline = createTimelinePanel(ctx);
document.getElementById('side')!.append(layers.el);
document.getElementById('tl')!.append(timeline.el);
store.subscribe((ch: StoreChange) => {
  layers.update(store.getState(), ch);
  timeline.update(store.getState(), ch);
});
layers.update(store.getState(), null);
timeline.update(store.getState(), null);
keymapApi.attach(window, dispatch, DEFAULT_KEYMAP, () => false);

// 페이지가 받은 이벤트 순서 기록(대상 요소의 클래스 첫 이름 또는 name)
const log: string[] = [];
const tag = (t: EventTarget | null): string => {
  if (!(t instanceof Element)) return String(t);
  const n = (t as HTMLInputElement).name;
  return `${t.tagName}${n ? `[${n}]` : t.classList.length ? '.' + t.classList[0] : ''}`;
};
for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'change', 'keydown', 'keyup', 'focusin', 'focusout']) {
  document.addEventListener(type, (e) => log.push(`${type}@${tag(e.target)}${type.startsWith('focus') ? '' : ''}`), true);
}

function center(sel: string, fx = 0.5): { x: number; y: number } | null {
  const el = document.querySelector(sel);
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width * fx, y: r.top + r.height / 2 };
}
function textCenter(text: string): { x: number; y: number } | null {
  const el = [...document.querySelectorAll('span')].find((s) => s.textContent === text);
  if (el === undefined) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function snap() {
  const s = store.getState();
  const a = document.activeElement;
  return {
    opacity: s.doc.layers[0].opacity,
    visible: s.doc.layers[0].visible,
    activeFrame: s.activeFrame,
    frames: s.doc.frames.length,
    undoDepth: store.history.undoDepth(),
    tool: s.tool,
    onion: s.onion,
    focus: a === null ? null : tag(a),
    sliderValue: (document.querySelector('.pxe-layer-opacity-range') as HTMLInputElement).value,
  };
}
const qa = { store, sent, log, center, textCenter, snap, clearLog: () => { log.length = 0; } };
(window as unknown as { __qa: typeof qa }).__qa = qa;
document.getElementById('out')!.textContent = 'ready';
