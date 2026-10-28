// ui-layers-timeline 브라우저 확인(QA). 패널 두 개를 실제 actionsApi·storeApi에 연결해 띄우고,
// 조작은 CDP 드라이버(ui-layers-timeline.cdp.mjs)가 실제 마우스·키 입력(trusted 이벤트)으로 한다.
import '../../../src/ui/shell.css';
import { actionsApi } from '../../../src/core/actions';
import { documentApi } from '../../../src/core/document';
import { storeApi } from '../../../src/core/store';
import type { Action, CoreAction, StoreChange } from '../../../src/core/types';
import { createLayersPanel } from '../../../src/ui/layers-panel';
import { createTimelinePanel } from '../../../src/ui/timeline-panel';
import { UI_THEME_VARS } from '../../../src/ui/types';

for (const [k, v] of Object.entries(UI_THEME_VARS)) document.documentElement.style.setProperty(k, v);

const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
const sent: string[] = [];
const changes: string[] = [];
const dispatch = (a: Action) => {
  sent.push(JSON.stringify(a));
  return actionsApi.apply(store, a as CoreAction);
};
const ctx = { store, dispatch };
const layers = createLayersPanel(ctx);
const timeline = createTimelinePanel(ctx);
document.getElementById('side')!.append(layers.el);
document.getElementById('tl')!.append(timeline.el);
store.subscribe((ch: StoreChange) => {
  changes.push([...ch.keys].join('|'));
  layers.update(store.getState(), ch);
  timeline.update(store.getState(), ch);
});
layers.update(store.getState(), null);
timeline.update(store.getState(), null);

// 단축키 처리기 자리에서 Space·Enter가 눌렸는지 기록한다(실제 keymap은 아직 없다)
const windowKeys: string[] = [];
window.addEventListener('keydown', (e) => windowKeys.push(`${e.code}@${(e.target as Element).tagName}`));

function rect(sel: string): { x: number; y: number } | null {
  const el = document.querySelector(sel);
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function btn(root: 'layers' | 'timeline', label: string): HTMLButtonElement | undefined {
  const host = root === 'layers' ? layers.el : timeline.el;
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
}
function btnRect(root: 'layers' | 'timeline', label: string): { x: number; y: number; disabled: boolean } | null {
  const b = btn(root, label);
  if (b === undefined) return null;
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
}
function snap() {
  const s = store.getState();
  return {
    layers: s.doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity })),
    rowIds: [...document.querySelectorAll('[data-layer-id]')].map((e) => e.getAttribute('data-layer-id')),
    rowNames: [...document.querySelectorAll('[data-layer-id] .pxe-layer-name')].map((e) => e.textContent),
    activeRow: [...document.querySelectorAll('[data-layer-id].is-active')].map((e) => e.getAttribute('data-layer-id')),
    activeLayerId: s.activeLayerId,
    nameInput: document.querySelector('.pxe-layer-name-input') !== null,
    focus: document.activeElement === null ? null : `${document.activeElement.tagName}.${document.activeElement.className}`,
    frames: s.doc.frames.map((f) => ({ id: f.id, duration: f.duration })),
    cells: [...document.querySelectorAll('[data-frame]')].map((e) => ({
      frame: e.getAttribute('data-frame'),
      text: e.textContent,
      active: e.classList.contains('is-active'),
    })),
    activeFrame: s.activeFrame,
    duration: (document.querySelector('.pxe-timeline-duration') as HTMLInputElement).value,
    durationInvalid: (document.querySelector('.pxe-timeline-duration') as HTMLInputElement).classList.contains('is-invalid'),
    onion: s.onion,
    onionChecked: (document.querySelector('.pxe-timeline-onion') as HTMLInputElement).checked,
    playing: s.preview.playing,
    playLabel: document.querySelector('[data-action="preview.togglePlay"]')?.textContent,
    undoDepth: store.history.undoDepth(),
    stripOverflow: (() => {
      const strip = document.querySelector('.pxe-timeline-frames') as HTMLElement;
      const panel = timeline.el;
      return { stripScrollW: strip.scrollWidth, stripClientW: strip.clientWidth, panelW: panel.getBoundingClientRect().width, bodyScrollW: document.body.scrollWidth };
    })(),
  };
}

const qa = {
  store,
  actionsApi,
  sent,
  changes,
  windowKeys,
  rect,
  btnRect,
  snap,
  undo: () => actionsApi.apply(store, { type: 'edit.undo' }),
  setDurationSelectAll: () => {
    const d = document.querySelector('.pxe-timeline-duration') as HTMLInputElement;
    d.select();
  },
  selectAllInName: () => {
    const i = document.querySelector('.pxe-layer-name-input') as HTMLInputElement | null;
    i?.select();
  },
};
(window as unknown as { __qa: typeof qa }).__qa = qa;
document.getElementById('out')!.textContent = 'ready';
