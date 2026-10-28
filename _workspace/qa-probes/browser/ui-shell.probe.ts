// ui-shell 브라우저 확인(QA). app-main(W5) 조립 순서를 흉내 내어 실제 W3 패널을 모두 붙인다.
// CoreAction은 실제 actionsApi로 처리하고, FileAction은 기록만 한다.
import { shellApi, createMenubar } from '../../../src/ui/shell';
import { createToolbar } from '../../../src/ui/toolbar';
import { createStatusbar } from '../../../src/ui/statusbar';
import { createColorPanel } from '../../../src/ui/color-panel';
import { createPalettePanel } from '../../../src/ui/palette-panel';
import { createPreviewPanel } from '../../../src/ui/preview-panel';
import { createLayersPanel } from '../../../src/ui/layers-panel';
import { createEffectsPanel } from '../../../src/ui/effects-panel';
import { createTimelinePanel } from '../../../src/ui/timeline-panel';
import { storeApi } from '../../../src/core/store';
import { documentApi } from '../../../src/core/document';
import { actionsApi } from '../../../src/core/actions';
import { FILE_ACTION_TYPES } from '../../../src/core/types';
import type { Action, ActionResult, CoreAction } from '../../../src/core/types';
import type { Panel } from '../../../src/ui/types';

const params = new URLSearchParams(location.search);
const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
const log: string[] = [];
const fileTypes: readonly string[] = FILE_ACTION_TYPES;
function isCore(a: Action): a is CoreAction {
  return !fileTypes.includes(a.type);
}
const dispatch = (a: Action): ActionResult => {
  log.push(a.type);
  if (isCore(a)) return actionsApi.apply(store, a);
  return { ok: true };
};
const root = document.getElementById('app');
if (root === null) throw new Error('#app 없음');
const r = shellApi.mount(root);
const ctx = { store, dispatch };
const panels: Panel[] = [];
const put = (p: Panel, host: HTMLElement): void => {
  host.append(p.el);
  panels.push(p);
};
const real = params.get('real') !== '0';
put(createMenubar(ctx), r.menubar);
put(createToolbar(ctx), r.toolbar);
put(createStatusbar(ctx), r.statusbar);
if (real) {
  put(createColorPanel(ctx), r.side);
  put(createPalettePanel(ctx), r.side);
  put(createPreviewPanel(ctx), r.side);
  put(createLayersPanel(ctx), r.side);
  put(createEffectsPanel(ctx), r.side);
  put(createTimelinePanel(ctx), r.timeline);
}
for (const p of panels) p.update(store.getState(), null);
store.subscribe((c) => {
  for (const p of panels) p.update(store.getState(), c);
});
if (params.get('banner') === '1') {
  r.banner.hidden = false;
  r.banner.textContent = '저장하지 않은 이전 작업이 있습니다(10:31)';
}
const canvas = document.createElement('canvas');
canvas.id = 'pxe-canvas';
canvas.style.width = '100%';
canvas.style.height = '100%';
// 렌더러가 장치 화소 크기를 크게 잡아도 배치가 흔들리지 않는지 보려고 일부러 크게 둔다
canvas.width = Number(params.get('cw') ?? '2400');
canvas.height = Number(params.get('ch') ?? '1600');
r.canvasHost.append(canvas);

function rect(el: Element): { x: number; y: number; w: number; h: number } {
  const b = el.getBoundingClientRect();
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
}

function measure(): unknown {
  const de = document.documentElement;
  const regions: Record<string, { x: number; y: number; w: number; h: number }> = {};
  for (const [k, el] of Object.entries(r)) regions[k] = rect(el);
  const visible = Object.entries(regions)
    .filter(([k]) => k !== 'banner' || !r.banner.hidden)
    .map(([k, v]) => ({
      k,
      inside: v.w > 0 && v.h > 0 && v.x >= 0 && v.y >= 0 && v.x + v.w <= innerWidth && v.y + v.h <= innerHeight,
    }));
  const area = Object.entries(regions).map(([k, v]) => [k, v.w * v.h] as const).sort((a, b) => b[1] - a[1]);
  const ov = (el: HTMLElement): number[] => [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight];
  const statusEl = r.statusbar.firstElementChild;
  const segs = [...document.querySelectorAll('.pxe-status-seg')].map((e) => {
    const b = e.getBoundingClientRect();
    return { text: e.textContent, right: Math.round(b.right), visible: b.width > 0 && b.right <= innerWidth };
  });
  const menuButtons = [...r.menubar.querySelectorAll('[data-action]')].map((e) => {
    const b = e.getBoundingClientRect();
    return { a: e.getAttribute('data-action'), inside: b.right <= innerWidth && b.bottom <= innerHeight && b.width > 0 };
  });
  return {
    inner: [innerWidth, innerHeight],
    docScroll: [de.scrollWidth, de.clientWidth, de.scrollHeight, de.clientHeight],
    bodyScroll: [document.body.scrollWidth, document.body.clientWidth],
    horizontalScroll: de.scrollWidth > de.clientWidth || document.body.scrollWidth > document.body.clientWidth,
    bodyOverflow: getComputedStyle(document.body).overflow,
    accent: getComputedStyle(document.body).getPropertyValue('--pxe-accent').trim(),
    regions,
    visible,
    largest: area[0][0],
    areaRank: area.map((x) => x[0]),
    overflow: {
      menubar: ov(r.menubar),
      toolbar: ov(r.toolbar),
      side: ov(r.side),
      timeline: ov(r.timeline),
      statusbar: ov(r.statusbar),
      statusInner: statusEl instanceof HTMLElement ? ov(statusEl) : null,
    },
    segs,
    menuButtons,
    canvasRect: rect(canvas),
    canvasPx: [canvas.width, canvas.height],
  };
}

function toolState(): unknown {
  return {
    tool: store.getState().tool,
    pressed: [...document.querySelectorAll('[data-tool]')]
      .filter((e) => e.getAttribute('aria-pressed') === 'true')
      .map((e) => e.getAttribute('data-tool')),
    active: [...document.querySelectorAll('[data-tool].is-active')].map((e) => e.getAttribute('data-tool')),
    activeBorder: (() => {
      const a = document.querySelector('[data-tool].is-active');
      return a === null ? null : getComputedStyle(a).borderTopColor;
    })(),
    shownOptions: [...document.querySelectorAll('[data-option]')]
      .filter((e) => getComputedStyle(e).display !== 'none')
      .map((e) => e.getAttribute('data-option')),
  };
}

function undoState(): unknown {
  const u = document.querySelector<HTMLButtonElement>('[data-action="edit.undo"]');
  const rd = document.querySelector<HTMLButtonElement>('[data-action="edit.redo"]');
  return { undo: u?.disabled, redo: rd?.disabled, canUndo: store.history.canUndo(), depth: store.history.undoDepth() };
}

Object.assign(window, { __qa: { store, regions: r, measure, toolState, undoState, log, dispatch } });
document.title = 'ready';
