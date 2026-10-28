// QA 확인용(fix-dialogs-enter-phaser 1회차). 실제 Chrome DOM에서 dialogsApi + fileActionsApi + keymap을 함께 붙이고
// CDP의 실제 키 입력(trusted 이벤트)으로 (브라우저) 수용 기준을 확인한다. 판정 근거로 쓰고 지우지 않는다.
import { fileActionsApi } from '../../../src/app/file-actions';
import { documentApi } from '../../../src/core/document';
import { storeApi } from '../../../src/core/store';
import type { ActionResult, PixelDocument } from '../../../src/core/types';
import type { ExportedFile } from '../../../src/io/types';
import { dialogsApi } from '../../../src/ui/dialog';
import { keymapApi } from '../../../src/ui/keymap';
import { DEFAULT_KEYMAP } from '../../../src/ui/types';
import type { Action } from '../../../src/ui/types';

function docWithFrames(frames: number, name: string): PixelDocument {
  const doc = documentApi.create({ width: 8, height: 8, name });
  for (let i = 2; i <= frames; i++) {
    doc.frames.push({ id: `f${i}`, duration: 100 });
    for (const l of doc.layers) l.cels.set(`f${i}`, { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) });
  }
  return doc;
}

const downloads: string[] = [];
const shortcutActions: string[] = [];
const windowKeydowns: string[] = [];
let last: ActionResult | null = null;
let running = false;

const dialogs = dialogsApi.create(document.body);
const store = storeApi.create(docWithFrames(6, 'hero/run'));
const handler = fileActionsApi.create({
  store,
  dispatchCore: () => ({ ok: true }),
  dialogs,
  files: {
    download: (f: ExportedFile) => void downloads.push(f.filename),
    pickText: async () => null,
  },
  storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } as never,
  hideBanner: () => {},
});
keymapApi.attach(
  window,
  (a: Action) => void shortcutActions.push(a.type),
  DEFAULT_KEYMAP,
  () => dialogs.isOpen(),
);
window.addEventListener('keydown', (e) => windowKeydowns.push(e.key));

function start(type: 'file.exportPng' | 'file.exportSheet'): void {
  last = null;
  running = true;
  (document.getElementById('opener') as HTMLButtonElement).focus();
  void handler({ type }).then((r) => {
    last = r;
    running = false;
  });
}

function state(): unknown {
  const active = document.activeElement;
  return {
    dialogOpen: dialogs.isOpen(),
    dialogs: document.querySelectorAll('[role=dialog]').length,
    kind: document.querySelector<HTMLElement>('[role=dialog]')?.dataset.dialog ?? null,
    activeTag: active?.tagName ?? null,
    activeField: active instanceof HTMLElement ? (active.dataset.field ?? active.dataset.dialogButton ?? active.id) : null,
    frameNames: document.querySelector('[data-field=frame-names]')?.textContent ?? null,
    frameNamesAfterEngine:
      document.querySelector('[data-field=engine-settings]')?.nextElementSibling ===
      document.querySelector('[data-field=frame-names]'),
    downloads: downloads.slice(),
    shortcutActions: shortcutActions.slice(),
    windowKeydowns: windowKeydowns.slice(),
    running,
    last,
  };
}

function focusCancel(): boolean {
  const b = document.querySelector<HTMLButtonElement>('[data-dialog-button=cancel]');
  b?.focus();
  return document.activeElement === b;
}

function reset(): void {
  downloads.length = 0;
  shortcutActions.length = 0;
  windowKeydowns.length = 0;
}

(window as unknown as { __qa: unknown }).__qa = { start, state, focusCancel, reset };
document.title = 'ready';
