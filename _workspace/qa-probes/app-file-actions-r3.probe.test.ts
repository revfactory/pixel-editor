// QA 확인용 테스트(app-file-actions 3회차, 개정 3). 소스를 고치지 않고 구현 담당 테스트와 다른 조건으로 확인한다.
// 기대값은 손으로 적은 좌표·색, 계약 주석, 명세 문장에서 가져온다.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import type { ActionResult, CoreAction, EditorStore, NewDocumentOptions, PixelDocument, RGBA } from '../../src/core/types';
import { projectApi } from '../../src/io/project';
import type { ExportedFile, PngExportOptions, SpriteSheetOptions } from '../../src/io/types';
import type { DialogApi } from '../../src/ui/types';
import { autosaveApi } from '../../src/app/autosave';
import { fileActionsApi } from '../../src/app/file-actions';
import { AUTOSAVE_KEY } from '../../src/app/types';
import type { AutosaveHandle, FileActionHandler, PickedFile, StorageLike } from '../../src/app/types';

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };

function paint(store: EditorStore, x: number, y: number, c: RGBA): void {
  const s = store.getState();
  const tx = store.history.beginTransaction('probe');
  bufferApi.set(tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id), x, y, c);
  tx.commit();
}

function hold(store: EditorStore, x: number, y: number, c: RGBA) {
  const s = store.getState();
  const tx = store.history.beginTransaction('held');
  bufferApi.set(tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id), x, y, c);
  store.notifyLivePixels();
  return tx;
}

function px(doc: PixelDocument, x: number, y: number): number[] {
  const b = documentApi.celAt(doc, 0, 0);
  const i = (y * b.width + x) * 4;
  return [b.data[i], b.data[i + 1], b.data[i + 2], b.data[i + 3]];
}

type MapStorage = StorageLike & { map: Map<string, string>; sets: () => number };

function mapStorage(): MapStorage {
  const map = new Map<string, string>();
  let sets = 0;
  return {
    map,
    sets: () => sets,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      sets++;
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

interface Rig {
  store: EditorStore;
  run: FileActionHandler;
  log: string[];
  confirms: string[];
  messages: string[];
  downloads: ExportedFile[];
  picks: (PickedFile | null)[];
  storage: MapStorage;
  handles: AutosaveHandle[];
  script: {
    confirm: boolean;
    newDocument: NewDocumentOptions | null;
    exportPng?: PngExportOptions | null;
    exportSheet?: SpriteSheetOptions | null;
  };
}

/** 조립 코드(main.ts) 계약대로 hideBanner 안에서 자동 저장을 한 번만 시작하는 장치 */
function rig(doc: PixelDocument = documentApi.create({ width: 8, height: 8 }), startOnHide = true): Rig {
  const store = storeApi.create(doc);
  const dispatch = (a: CoreAction): ActionResult => actionsApi.apply(store, a);
  const log: string[] = [];
  const confirms: string[] = [];
  const messages: string[] = [];
  const downloads: ExportedFile[] = [];
  const picks: (PickedFile | null)[] = [];
  const storage = mapStorage();
  const handles: AutosaveHandle[] = [];
  const script: Rig['script'] = { confirm: true, newDocument: null };
  store.subscribe((c) => {
    log.push(`change[${[...c.keys].sort().join(',')}] dirty=${store.getState().dirty} rev=${store.getState().revision}`);
  });
  const dialogs: DialogApi = {
    isOpen: () => false,
    confirm: async (m) => {
      confirms.push(m);
      return script.confirm;
    },
    message: async (t) => {
      messages.push(t);
    },
    newDocument: async () => script.newDocument,
    exportPng: async (_d, init) => (script.exportPng === undefined ? init : script.exportPng),
    exportSheet: async (_d, init) => (script.exportSheet === undefined ? init : script.exportSheet),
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
      log.push(`hideBanner dirty=${store.getState().dirty}`);
      if (startOnHide && handles.length === 0) handles.push(autosaveApi.start(store, storage, () => {}));
    },
  });
  return { store, run, log, confirms, messages, downloads, picks, storage, handles, script };
}

function putRecord(storage: StorageLike, doc: PixelDocument, revision = 5): string {
  const project = projectApi.serialize(doc);
  storage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: '2026-10-13T09:00:00.000Z', revision, project }));
  return project;
}

function yesterday(): PixelDocument {
  const s = storeApi.create(documentApi.create({ width: 8, height: 8, name: 'yesterday' }));
  paint(s, 7, 0, RED);
  return s.getState().doc;
}

describe('R3 autosave.restore 순서와 저장 안 됨 표시', () => {
  afterEach(() => vi.useRealTimers());

  it('Q1 알림 순서: 문서 교체(revision) → dirty 표시 → hideBanner. hideBanner 뒤에는 revision을 올리는 알림이 없다', async () => {
    const r = rig();
    putRecord(r.storage, yesterday());
    const res = await r.run({ type: 'autosave.restore' });
    expect(res.ok).toBe(true);
    // 첫 알림은 문서 교체(dirty=false, revision 1), 둘째는 markDirty(dirty 키만), 셋째가 hideBanner
    expect(r.log[0]).toMatch(/^change\[.*doc.*revision.*\] dirty=false rev=1$/);
    expect(r.log[1]).toBe('change[dirty] dirty=true rev=1');
    expect(r.log[2]).toBe('hideBanner dirty=true');
    const afterHide = r.log.slice(3);
    expect(afterHide.every((l) => !l.includes('revision'))).toBe(true);
    expect(r.store.getState().revision).toBe(1);
    r.handles.forEach((h) => h.stop());
  });

  it('Q2 hideBanner에서 시작한 자동 저장은 복원 직후 기록을 덮지 않고, 저장(markSaved)도 쓰지 않으며, 다음 편집 1000ms 뒤에 쓴다', async () => {
    vi.useFakeTimers();
    const r = rig();
    const project = putRecord(r.storage, yesterday());
    const setsBefore = r.storage.sets();
    expect((await r.run({ type: 'autosave.restore' })).ok).toBe(true);
    expect(r.handles).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(r.storage.sets()).toBe(setsBefore);
    expect(autosaveApi.read(r.storage)?.project).toBe(project);

    expect((await r.run({ type: 'file.save' })).ok).toBe(true);
    expect(r.store.getState().dirty).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(r.storage.sets()).toBe(setsBefore);

    paint(r.store, 1, 1, BLUE);
    vi.advanceTimersByTime(999);
    expect(r.storage.sets()).toBe(setsBefore);
    vi.advanceTimersByTime(1);
    expect(r.storage.sets()).toBe(setsBefore + 1);
    const rec = autosaveApi.read(r.storage);
    expect(rec?.revision).toBe(r.store.getState().revision);
    const parsed = projectApi.parse(rec?.project ?? '');
    expect(parsed.ok && [px(parsed.doc, 7, 0), px(parsed.doc, 1, 1)]).toEqual([
      [255, 0, 0, 255],
      [0, 0, 255, 255],
    ]);
    r.handles.forEach((h) => h.stop());
  });

  it('Q3 복원 뒤 file.open에서 확인을 받아들이고 파일을 열면 dirty가 false가 되고 다음 file.new는 묻지 않는다', async () => {
    const r = rig();
    putRecord(r.storage, yesterday());
    await r.run({ type: 'autosave.restore' });
    const other = storeApi.create(documentApi.create({ width: 4, height: 4, name: 'other' }));
    paint(other, 0, 0, BLUE);
    r.picks.push({ name: 'other.pxe.json', text: projectApi.serialize(other.getState().doc) });
    r.script.confirm = true;
    expect((await r.run({ type: 'file.open' })).ok).toBe(true);
    expect(r.confirms).toHaveLength(1);
    expect(r.store.getState().dirty).toBe(false);
    expect(r.store.getState().doc.name).toBe('other');
    r.script.newDocument = { width: 16, height: 16 };
    expect((await r.run({ type: 'file.new' })).ok).toBe(true);
    expect(r.confirms).toHaveLength(1);
    r.handles.forEach((h) => h.stop());
  });

  it('Q4 기록의 project가 version 2이면 오류를 보이고 배너·dirty·문서가 그대로다', async () => {
    const r = rig();
    const before = r.store.getState().doc;
    const v2 = JSON.stringify({ ...JSON.parse(projectApi.serialize(yesterday())), version: 2 });
    r.storage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: 'x', revision: 1, project: v2 }));
    const res = await r.run({ type: 'autosave.restore' });
    expect(res.ok).toBe(false);
    expect(r.messages).toHaveLength(1);
    expect(r.log.filter((l) => l.startsWith('hideBanner'))).toEqual([]);
    expect(r.store.getState().dirty).toBe(false);
    expect(r.store.getState().doc).toBe(before);
  });

  it('Q5 관찰: 배너가 떠 있는 동안 그린 뒤 [복원]을 누르면 확인 없이 그린 내용이 바뀐다(명세에 확인 요구 없음)', async () => {
    const r = rig();
    putRecord(r.storage, yesterday());
    paint(r.store, 3, 3, BLUE);
    expect(r.store.getState().dirty).toBe(true);
    const res = await r.run({ type: 'autosave.restore' });
    expect(res.ok).toBe(true);
    expect(r.confirms).toEqual([]);
    expect(px(r.store.getState().doc, 3, 3)).toEqual([0, 0, 0, 0]);
    r.handles.forEach((h) => h.stop());
  });
});

describe('R3 팔레트·내보내기 파일 이름 줄기', () => {
  it('Q6 줄바꿈·앞뒤 점·한글 이름에서 팔레트 파일 이름과 gpl Name 줄이 같은 줄기를 쓴다', async () => {
    const cases: [string, string][] = [
      ['hero\nrun', 'hero_run'],
      ['..dot..', 'dot'],
      ['주인공/달리기', '주인공_달리기'],
      ['a*b?c', 'a_b_c'],
    ];
    for (const [name, stem] of cases) {
      const r = rig({ ...documentApi.create({ width: 2, height: 2 }), name });
      await r.run({ type: 'palette.export', format: 'gpl' });
      await r.run({ type: 'palette.export', format: 'hex' });
      expect(r.downloads.map((f) => f.filename)).toEqual([`${stem}.gpl`, `${stem}.hex`]);
      const gpl = new TextDecoder().decode(r.downloads[0].bytes);
      expect(gpl.split('\n')[1]).toBe(`Name: ${stem}`);
      // 프로젝트 저장 이름도 같은 줄기
      await r.run({ type: 'file.save' });
      expect(r.downloads[2].filename).toBe(`${stem}.pxe.json`);
    }
  });

  it("Q7 이름이 'a:b'인 문서의 PNG 내보내기는 'a_b.png', 2배면 'a_b@2x.png'", async () => {
    const r = rig({ ...documentApi.create({ width: 2, height: 2 }), name: 'a:b' });
    await r.run({ type: 'file.exportPng' });
    r.script.exportPng = { scale: 2, frameIndex: 0 };
    await r.run({ type: 'file.exportPng' });
    expect(r.downloads.map((f) => f.filename)).toEqual(['a_b.png', 'a_b@2x.png']);
  });
});

describe('R3 자동 저장 트랜잭션·revision 조건', () => {
  afterEach(() => vi.useRealTimers());

  it.each([1, 300, 999, 1000, 2500])(
    'Q8 커밋 999ms 뒤 트랜잭션을 열고, 미룬 뒤 %ims 뒤에 취소하면 취소 후 1000ms 안에 커밋된 상태만 쓴다',
    (cancelAfter) => {
      vi.useFakeTimers();
      const s = mapStorage();
      const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
      const h = autosaveApi.start(store, s, () => {});
      paint(store, 0, 0, RED);
      vi.advanceTimersByTime(999);
      const tx = hold(store, 5, 5, BLUE);
      vi.advanceTimersByTime(1); // t=1000: 쓸 시점이지만 획 도중
      expect(s.sets()).toBe(0);
      vi.advanceTimersByTime(cancelAfter);
      expect(s.sets()).toBe(0);
      tx.cancel();
      store.notifyLivePixels();
      vi.advanceTimersByTime(1000);
      expect(s.sets()).toBe(1);
      const parsed = projectApi.parse(autosaveApi.read(s)?.project ?? '');
      expect(parsed.ok && [px(parsed.doc, 0, 0), px(parsed.doc, 5, 5)]).toEqual([
        [255, 0, 0, 255],
        [0, 0, 0, 0],
      ]);
      vi.advanceTimersByTime(10_000);
      expect(s.sets()).toBe(1);
      h.stop();
    },
  );

  it('Q9 markDirty·markSaved·live 알림만 섞어 부르면 10초 동안 쓰지 않는다. 그 뒤 undo는 쓴다', () => {
    vi.useFakeTimers();
    const s = mapStorage();
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    paint(store, 0, 0, RED); // start 전 변경은 대상 아님
    const h = autosaveApi.start(store, s, () => {});
    store.markSaved();
    store.markDirty();
    store.notifyLivePixels();
    store.markSaved();
    store.markDirty();
    vi.advanceTimersByTime(10_000);
    expect(s.sets()).toBe(0);
    store.history.undo();
    vi.advanceTimersByTime(1000);
    expect(s.sets()).toBe(1);
    const parsed = projectApi.parse(autosaveApi.read(s)?.project ?? '');
    expect(parsed.ok && px(parsed.doc, 0, 0)).toEqual([0, 0, 0, 0]);
    h.stop();
  });
});
