// fix-preview-dpr 브라우저 확인(QA). 셸 배치에 미리보기·효과 패널을 붙이고 실제 actionsApi로 액션을 처리한다.
// 문서 32×32: 짝수 열은 빨강, 홀수 열은 초록. 배율 2면 문서 화소 하나가 캔버스 화소 2개가 된다.
import { shellApi } from '../../../src/ui/shell';
import { createPreviewPanel } from '../../../src/ui/preview-panel';
import { createEffectsPanel } from '../../../src/ui/effects-panel';
import { storeApi } from '../../../src/core/store';
import { documentApi } from '../../../src/core/document';
import { bufferApi } from '../../../src/core/buffer';
import { actionsApi } from '../../../src/core/actions';
import { FILE_ACTION_TYPES } from '../../../src/core/types';
import type { Action, ActionResult, CoreAction } from '../../../src/core/types';
import type { Panel } from '../../../src/ui/types';

const doc = documentApi.create({ width: 32, height: 32 });
const cel = documentApi.celAt(doc, 0, 0);
for (let y = 0; y < 32; y++) {
  for (let x = 0; x < 32; x++) {
    bufferApi.set(cel, x, y, x % 2 === 0 ? { r: 255, g: 0, b: 0, a: 255 } : { r: 0, g: 255, b: 0, a: 255 });
  }
}
const store = storeApi.create(doc);
const fileTypes: readonly string[] = FILE_ACTION_TYPES;
function isCore(a: Action): a is CoreAction {
  return !fileTypes.includes(a.type);
}
const log: string[] = [];
const dispatch = (a: Action): ActionResult => {
  log.push(a.type);
  if (isCore(a)) return actionsApi.apply(store, a);
  return { ok: true };
};
const root = document.getElementById('app');
if (root === null) throw new Error('#app 없음');
const r = shellApi.mount(root);
const ctx = { store, dispatch };
const panels: Panel[] = [createPreviewPanel(ctx), createEffectsPanel(ctx)];
for (const p of panels) r.side.append(p.el);
for (const p of panels) p.update(store.getState(), null);
store.subscribe((c) => {
  for (const p of panels) p.update(store.getState(), c);
});

let resizeCount = 0;
window.addEventListener('resize', () => {
  resizeCount++;
});

function measure(): Record<string, unknown> {
  const c = document.getElementById('pxe-preview-canvas');
  if (!(c instanceof HTMLCanvasElement)) throw new Error('미리보기 캔버스 없음');
  const b = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio;
  return {
    dpr,
    canvasW: c.width,
    canvasH: c.height,
    styleW: c.style.width,
    styleH: c.style.height,
    rectX: b.x,
    rectY: b.y,
    rectW: b.width,
    rectH: b.height,
    ratioW: (b.width * dpr) / c.width,
    ratioH: (b.height * dpr) / c.height,
    resizeCount,
    scale: store.getState().preview.scale,
  };
}

Object.assign(window, { __qa: { store, dispatch, log, measure, panels } });
document.title = 'ready';
