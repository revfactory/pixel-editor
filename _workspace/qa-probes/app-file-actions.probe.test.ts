// QA 확인용 테스트(app-file-actions 1회차). 소스를 고치지 않고 구현 담당 테스트에 없는 경로를 확인한다.
// 기대값은 손으로 적은 좌표·색과 계약 문구에서 가져온다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import type { ActionResult, CoreAction, EditorStore, NewDocumentOptions, PixelDocument, RGBA } from '../../src/core/types';
import { projectApi } from '../../src/io/project';
import type { ExportedFile, PngExportOptions, SpriteSheetOptions } from '../../src/io/types';
import type { DialogApi } from '../../src/ui/types';
import { autosaveApi } from '../../src/app/autosave';
import { browserFilesApi } from '../../src/app/browser-files';
import { fileActionsApi } from '../../src/app/file-actions';
import { AUTOSAVE_KEY } from '../../src/app/types';
import type { FileActionHandler, PickedFile, StorageLike } from '../../src/app/types';

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };

function paint(store: EditorStore, x: number, y: number, c: RGBA): void {
  const s = store.getState();
  const tx = store.history.beginTransaction('probe');
  bufferApi.set(tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id), x, y, c);
  tx.commit();
}

function px(doc: PixelDocument, x: number, y: number): number[] {
  const b = documentApi.celAt(doc, 0, 0);
  const i = (y * b.width + x) * 4;
  return [b.data[i], b.data[i + 1], b.data[i + 2], b.data[i + 3]];
}

interface Rig {
  store: EditorStore;
  run: FileActionHandler;
  confirms: string[];
  messages: string[];
  downloads: ExportedFile[];
  picks: (PickedFile | null)[];
  storage: StorageLike & { map: Map<string, string> };
  hides: () => number;
  dialogs: {
    confirm: boolean | 'throw';
    newDocument: NewDocumentOptions | null;
    exportPng?: PngExportOptions | null;
    exportSheet?: SpriteSheetOptions | null;
  };
}

function rig(doc: PixelDocument = documentApi.create({ width: 8, height: 8 })): Rig {
  const store = storeApi.create(doc);
  const dispatch = (a: CoreAction): ActionResult => actionsApi.apply(store, a);
  const confirms: string[] = [];
  const messages: string[] = [];
  const downloads: ExportedFile[] = [];
  const picks: (PickedFile | null)[] = [];
  const map = new Map<string, string>();
  const storage = {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
  let hides = 0;
  const dialogsScript: Rig['dialogs'] = { confirm: true, newDocument: null };
  const dialogs: DialogApi = {
    isOpen: () => false,
    confirm: async (m) => {
      confirms.push(m);
      if (dialogsScript.confirm === 'throw') throw new Error('대화상자 오류');
      return dialogsScript.confirm;
    },
    message: async (t) => {
      messages.push(t);
    },
    newDocument: async () => dialogsScript.newDocument,
    exportPng: async (_d, init) => (dialogsScript.exportPng === undefined ? init : dialogsScript.exportPng),
    exportSheet: async (_d, init) => (dialogsScript.exportSheet === undefined ? init : dialogsScript.exportSheet),
  };
  const run = fileActionsApi.create({
    store,
    dispatchCore: dispatch,
    dialogs,
    files: {
      download: (f) => {
        downloads.push(f);
      },
      pickText: async () => picks.shift() ?? null,
    },
    storage,
    hideBanner: () => {
      hides++;
    },
  });
  return { store, run, confirms, messages, downloads, picks, storage, hides: () => hides, dialogs: dialogsScript };
}

describe('app-file-actions QA probe', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('P1 복원 직후 dirty는 false이고(store 계약), 그 상태에서 file.new는 확인 없이 진행된다', async () => {
    const r = rig();
    const src = storeApi.create(documentApi.create({ width: 8, height: 8, name: 'saved' }));
    paint(src, 2, 2, RED);
    r.storage.setItem(
      AUTOSAVE_KEY,
      JSON.stringify({ savedAt: '2026-10-14T00:00:00.000Z', revision: 3, project: projectApi.serialize(src.getState().doc) }),
    );
    const restored = await r.run({ type: 'autosave.restore' });
    expect(restored.ok).toBe(true);
    expect(px(r.store.getState().doc, 2, 2)).toEqual([255, 0, 0, 255]);
    // 명세 의도(아직 파일로 저장하지 않음)와 달리 dirty=false
    expect(r.store.getState().dirty).toBe(false);
    r.dialogs.newDocument = { width: 8, height: 8 };
    const created = await r.run({ type: 'file.new' });
    expect(created.ok).toBe(true);
    expect(r.confirms).toEqual([]);
    expect(px(r.store.getState().doc, 2, 2)).toEqual([0, 0, 0, 0]);
  });

  it('P2 획 진행 중에 타이머가 울리면 아직 커밋하지 않은 화소가 기록에 들어가고, 획을 취소해도 기록이 남는다', () => {
    vi.useFakeTimers();
    const storage = new Map<string, string>();
    const s: StorageLike = {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => {
        storage.set(k, v);
      },
      removeItem: (k) => {
        storage.delete(k);
      },
    };
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const handle = autosaveApi.start(store, s, () => {});
    paint(store, 0, 0, RED); // revision 1, 타이머 시작
    vi.advanceTimersByTime(500);
    // 두 번째 획을 시작해 화소를 바꾼 채 누르고 있다
    const st = store.getState();
    const tx = store.history.beginTransaction('held');
    bufferApi.set(tx.cel(st.activeLayerId, st.doc.frames[0].id), 5, 5, BLUE);
    store.notifyLivePixels();
    vi.advanceTimersByTime(500); // 첫 획의 타이머가 획 도중에 울린다
    const rec1 = autosaveApi.read(s);
    expect(rec1).not.toBeNull();
    const p1 = projectApi.parse(rec1?.project ?? '');
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    // 아직 커밋하지 않은 (5,5)가 기록에 들어 있다
    expect(px(p1.doc, 5, 5)).toEqual([0, 0, 255, 255]);
    tx.cancel();
    store.notifyLivePixels();
    vi.advanceTimersByTime(10_000);
    expect(px(store.getState().doc, 5, 5)).toEqual([0, 0, 0, 0]);
    const p2 = projectApi.parse(autosaveApi.read(s)?.project ?? '');
    // 취소한 획이 기록에 그대로 남아 복원하면 나타난다
    expect(p2.ok && px(p2.doc, 5, 5)).toEqual([0, 0, 255, 255]);
    handle.stop();
  });

  it('P3 대화상자가 정수가 아닌 배율을 돌려주면 예외 없이 ok false, 내려받기 없음, 오류 알림', async () => {
    const r = rig();
    r.dialogs.exportPng = { scale: 1.5, frameIndex: 0 };
    const res = await r.run({ type: 'file.exportPng' });
    expect(res.ok).toBe(false);
    expect(r.downloads).toEqual([]);
    expect(r.store.getState().notice?.level).toBe('error');
  });

  it('P4 confirm이 예외를 던져도 ok false로 끝나고 문서가 그대로다', async () => {
    const r = rig();
    paint(r.store, 0, 0, RED);
    const before = r.store.getState().doc;
    r.dialogs.confirm = 'throw';
    const res = await r.run({ type: 'file.open' });
    expect(res).toEqual({ ok: false, message: '대화상자 오류' });
    expect(r.store.getState().doc).toBe(before);
  });

  it('P5 file.open 뒤 autosave가 연 문서를 기록하고, undo도 저장 대상이다', async () => {
    vi.useFakeTimers();
    const r = rig();
    const handle = autosaveApi.start(r.store, r.storage, () => {});
    const src = storeApi.create(documentApi.create({ width: 4, height: 4, name: 'opened' }));
    paint(src, 1, 1, RED);
    r.picks.push({ name: 'opened.pxe.json', text: projectApi.serialize(src.getState().doc) });
    const res = await r.run({ type: 'file.open' });
    expect(res.ok).toBe(true);
    vi.advanceTimersByTime(1000);
    const p = projectApi.parse(autosaveApi.read(r.storage)?.project ?? '');
    expect(p.ok && [p.doc.name, p.doc.width]).toEqual(['opened', 4]);
    paint(r.store, 0, 0, BLUE);
    vi.advanceTimersByTime(1000);
    const rev = r.store.getState().revision;
    r.store.history.undo();
    vi.advanceTimersByTime(1000);
    expect(autosaveApi.read(r.storage)?.revision).toBe(rev + 1);
    handle.stop();
  });

  it('P6 대문자 확장자 .GPL 팔레트를 불러온다', async () => {
    const r = rig();
    r.picks.push({ name: 'LANE.GPL', text: 'GIMP Palette\nName: x\n#\n255 0 0 red\n0 0 255\n255 0 0\nbad line\n' });
    const res = await r.run({ type: 'palette.import' });
    expect(res.ok).toBe(true);
    expect(r.store.getState().doc.palette).toEqual([RED, BLUE]);
    expect(r.store.getState().notice?.text).toBe('팔레트 2색을 불러왔습니다(건너뛴 중복 1개, 잘못된 줄 1개)');
  });

  it('P7 타입 밖 액션은 예외 없이 ok false', async () => {
    const r = rig();
    const bogus: FileActionHandler = r.run;
    const res = await bogus(JSON.parse('{"type":"file.bogus"}'));
    expect(res.ok).toBe(false);
    const fmt = await bogus(JSON.parse('{"type":"palette.export","format":"act"}'));
    expect(fmt.ok).toBe(false);
    expect(r.downloads).toEqual([]);
  });

  it('P8 download는 오프셋이 있는 Uint8Array 뷰에서도 뷰 범위의 바이트만 Blob에 넣는다', async () => {
    vi.useFakeTimers();
    const anchor = { href: '', download: '', style: { display: '' }, click: () => {}, remove: () => {} };
    vi.stubGlobal('document', { createElement: () => anchor, body: { append: () => {} } });
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((o) => {
      if (o instanceof Blob) blobs.push(o);
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const big = new Uint8Array([9, 9, 1, 2, 3, 9]);
    browserFilesApi.create().download({ filename: 'a.bin', mime: 'text/plain', bytes: big.subarray(2, 5) });
    expect([...new Uint8Array(await blobs[0].arrayBuffer())]).toEqual([1, 2, 3]);
    expect(anchor.download).toBe('a.bin');
  });

  it('P9 discard는 다른 키를 남기고 자동 저장 키만 지운다. removeItem 예외는 ok false로 돌아온다', async () => {
    const r = rig();
    r.storage.setItem(AUTOSAVE_KEY, '{}');
    r.storage.setItem('keep', '1');
    expect((await r.run({ type: 'autosave.discard' })).ok).toBe(true);
    expect([...r.storage.map.keys()]).toEqual(['keep']);
    r.storage.removeItem = () => {
      throw new Error('SecurityError');
    };
    const res = await r.run({ type: 'autosave.discard' });
    expect(res).toEqual({ ok: false, message: 'SecurityError' });
  });
});

describe('autosave 기본 지연', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('P10 delayMs를 생략하면 AUTOSAVE_DELAY_MS(1000)를 쓰고, 지정하면 그 값을 쓴다', () => {
    const map = new Map<string, string>();
    const s: StorageLike = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: () => {} };
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const h = autosaveApi.start(store, s, () => {}, 250);
    paint(store, 0, 0, RED);
    vi.advanceTimersByTime(249);
    expect(map.size).toBe(0);
    vi.advanceTimersByTime(1);
    expect(map.size).toBe(1);
    h.stop();
  });
});

describe('app-main 시작 순서(계획 12단계)와 복원', () => {
  afterEach(() => vi.useRealTimers());
  it('P11 기록이 있는 채로 start한 뒤 배너를 두고 편집하면 1초 뒤 옛 기록이 덮여 [복원]이 옛 작업을 돌려주지 못한다', async () => {
    vi.useFakeTimers();
    const r = rig();
    const old = storeApi.create(documentApi.create({ width: 8, height: 8, name: 'yesterday' }));
    paint(old, 7, 7, RED);
    r.storage.setItem(
      AUTOSAVE_KEY,
      JSON.stringify({ savedAt: '2026-10-13T00:00:00.000Z', revision: 9, project: projectApi.serialize(old.getState().doc) }),
    );
    // 계획 app-main (12): autosaveApi.start → autosaveApi.read로 배너 표시
    const handle = autosaveApi.start(r.store, r.storage, () => {});
    expect(autosaveApi.read(r.storage)).not.toBeNull();
    // 배너를 무시하고 그리기 시작
    paint(r.store, 0, 0, BLUE);
    vi.advanceTimersByTime(1000);
    const res = await r.run({ type: 'autosave.restore' });
    expect(res.ok).toBe(true);
    const doc = r.store.getState().doc;
    expect(doc.name).toBe('sprite');
    expect(px(doc, 7, 7)).toEqual([0, 0, 0, 0]);
    expect(px(doc, 0, 0)).toEqual([0, 0, 255, 255]);
    handle.stop();
  });
});
