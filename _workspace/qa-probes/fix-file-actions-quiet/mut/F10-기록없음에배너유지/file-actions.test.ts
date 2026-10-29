import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionsApi } from '../../../../../src/core/actions';
import { bufferApi } from '../../../../../src/core/buffer';
import { colorApi } from '../../../../../src/core/color';
import { documentApi } from '../../../../../src/core/document';
import { storeApi } from '../../../../../src/core/store';
import type {
  ActionResult,
  CoreAction,
  EditorStore,
  FileAction,
  NewDocumentOptions,
  NoticeLevel,
  PixelBuffer,
  PixelDocument,
  RGBA,
} from '../../../../../src/core/types';
import { pngApi } from '../../../../../src/io/png';
import { projectApi } from '../../../../../src/io/project';
import type { ExportedFile, PngExportOptions, SpriteSheetOptions } from '../../../../../src/io/types';
import { createPenTool } from '../../../../../src/tools/pen';
import type { PointerInput, ToolContext } from '../../../../../src/tools/types';
import type { DialogApi } from '../../../../../src/ui/types';
import { autosaveApi } from './autosave';
import { browserFilesApi } from '../../../../../src/app/browser-files';
import { fileActionsApi } from './file-actions';
import { AUTOSAVE_KEY, FILE_ACTION_NEEDS_DIALOG_MESSAGE } from '../../../../../src/app/types';
import type { AutosaveHandle, AutosaveRecord, BrowserFiles, FileActionHandler, PickedFile, StorageLike } from '../../../../../src/app/types';

// ─────────────────────────────────────────────────────────────
// 도우미. 화소 기대값은 ASCII 격자로 손으로 적는다(구현과 같은 계산으로 만들지 않는다)
// ─────────────────────────────────────────────────────────────

const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const HALF_CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 128 }; // #08f8f880
const MAGENTA: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }; // #c808f8
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 };

const LEGEND: Readonly<Record<string, RGBA>> = { '.': CLEAR, K: BLACK, C: CYAN, H: HALF_CYAN, M: MAGENTA };

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

/** 활성 레이어·프레임 셀에 화소를 찍는다. 실제 도구처럼 히스토리 트랜잭션을 거쳐 dirty·revision이 바뀐다 */
function paint(store: EditorStore, pixels: readonly (readonly [number, number, RGBA])[]): void {
  const s = store.getState();
  const tx = store.history.beginTransaction('테스트 획');
  const cel = tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id);
  for (const [x, y, c] of pixels) bufferApi.set(cel, x, y, c);
  tx.commit();
}

function activeCel(store: EditorStore): PixelBuffer {
  const s = store.getState();
  return documentApi.getCel(s.doc, s.activeLayerId, s.doc.frames[s.activeFrame].id);
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function paletteHex(doc: PixelDocument): string[] {
  return doc.palette.map((c) => colorApi.toHex(c));
}

/** 다른 문서(열기·복원 원본): 8×8 'runner', 화소 두 개 */
function runnerProjectText(): { text: string; celHash: string } {
  const src = storeApi.create(documentApi.create({ width: 8, height: 8, name: 'runner' }));
  paint(src, [
    [0, 0, MAGENTA],
    [7, 7, CYAN],
  ]);
  return { text: projectApi.serialize(src.getState().doc), celHash: bufferApi.hash(activeCel(src)) };
}

// ─────────────────────────────────────────────────────────────
// 가짜 대화상자·파일·저장소
// ─────────────────────────────────────────────────────────────

/** 대화상자 응답. exportPng·exportSheet가 undefined면 받은 초기값으로 확인한 것으로 본다 */
interface DialogScript {
  confirm: boolean;
  newDocument: NewDocumentOptions | null;
  exportPng?: PngExportOptions | null;
  exportSheet?: SpriteSheetOptions | null;
}

interface DialogLog {
  readonly confirms: { message: string; okLabel: string | undefined }[];
  readonly messages: { text: string; level: NoticeLevel | undefined }[];
  readonly newDocument: NewDocumentOptions[];
  readonly exportPng: PngExportOptions[];
  readonly exportSheet: SpriteSheetOptions[];
}

function fakeDialogs(script: DialogScript): { api: DialogApi; log: DialogLog } {
  const log: DialogLog = { confirms: [], messages: [], newDocument: [], exportPng: [], exportSheet: [] };
  const api: DialogApi = {
    isOpen: () => false,
    confirm: async (message, okLabel) => {
      log.confirms.push({ message, okLabel });
      return script.confirm;
    },
    message: async (text, level) => {
      log.messages.push({ text, level });
    },
    newDocument: async (initial) => {
      log.newDocument.push(initial);
      return script.newDocument;
    },
    exportPng: async (_doc, initial) => {
      log.exportPng.push(initial);
      return script.exportPng === undefined ? initial : script.exportPng;
    },
    exportSheet: async (_doc, initial) => {
      log.exportSheet.push(initial);
      return script.exportSheet === undefined ? initial : script.exportSheet;
    },
  };
  return { api, log };
}

interface FakeFiles {
  readonly api: BrowserFiles;
  readonly downloads: ExportedFile[];
  readonly accepts: string[];
}

/** pickText는 picks를 앞에서부터 하나씩 돌려준다(없으면 취소) */
function fakeFiles(picks: (PickedFile | null)[]): FakeFiles {
  const downloads: ExportedFile[] = [];
  const accepts: string[] = [];
  const api: BrowserFiles = {
    download: (file) => {
      downloads.push(file);
    },
    pickText: async (accept) => {
      accepts.push(accept);
      return picks.shift() ?? null;
    },
  };
  return { api, downloads, accepts };
}

interface FakeStorage extends StorageLike {
  readonly map: Map<string, string>;
  setCalls: number;
}

function fakeStorage(): FakeStorage {
  const map = new Map<string, string>();
  const storage: FakeStorage = {
    map,
    setCalls: 0,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      storage.setCalls++;
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  return storage;
}

interface Harness {
  readonly store: EditorStore;
  readonly run: FileActionHandler;
  readonly script: DialogScript;
  readonly dialogs: DialogLog;
  readonly files: FakeFiles;
  readonly storage: FakeStorage;
  readonly picks: (PickedFile | null)[];
  readonly bannerHides: () => number;
  /** hideBanner가 불린 순간의 store dirty. 조립 코드가 이 시점에 자동 저장을 시작하므로 그 전에 표시가 끝나야 한다 */
  readonly dirtyAtHide: boolean[];
  readonly dispatch: (a: CoreAction) => ActionResult;
}

function setup(doc: PixelDocument = documentApi.create({ width: 32, height: 32 })): Harness {
  const store = storeApi.create(doc);
  const dispatch = (a: CoreAction): ActionResult => actionsApi.apply(store, a);
  const script: DialogScript = { confirm: true, newDocument: null };
  const d = fakeDialogs(script);
  const picks: (PickedFile | null)[] = [];
  const files = fakeFiles(picks);
  const storage = fakeStorage();
  const dirtyAtHide: boolean[] = [];
  const run = fileActionsApi.create({
    store,
    dispatchCore: dispatch,
    dialogs: d.api,
    files: files.api,
    storage,
    hideBanner: () => {
      dirtyAtHide.push(store.getState().dirty);
    },
  });
  return {
    store,
    run,
    script,
    dialogs: d.log,
    files,
    storage,
    picks,
    bannerHides: () => dirtyAtHide.length,
    dirtyAtHide,
    dispatch,
  };
}

// ─────────────────────────────────────────────────────────────
// file.save
// ─────────────────────────────────────────────────────────────

describe('file.save', () => {
  it("file.save는 가짜 files에 'sprite.pxe.json' 파일 하나를 내려받게 하고, 그 내용을 projectApi.parse하면 ok true이며, 실행 뒤 store dirty가 false다", async () => {
    const h = setup(documentApi.create({ width: 4, height: 3 }));
    paint(h.store, [
      [0, 0, BLACK],
      [1, 1, HALF_CYAN],
      [3, 2, CYAN],
    ]);
    expect(h.store.getState().dirty).toBe(true);

    const result = await h.run({ type: 'file.save' });

    expect(result.ok).toBe(true);
    expect(h.files.downloads).toHaveLength(1);
    const file = h.files.downloads[0];
    expect(file.filename).toBe('sprite.pxe.json');
    expect(file.mime).toBe('application/json');
    const parsed = projectApi.parse(decodeText(file.bytes));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 반투명 화소(H)까지 RGBA가 그대로 돌아온다
    expect(toRows(documentApi.celAt(parsed.doc, 0, 0))).toEqual(['K...', '.H..', '...C']);
    expect(h.store.getState().dirty).toBe(false);
  });

  it('1×1 문서도 이름 그대로 저장되고 저장 알림을 남긴다', async () => {
    const h = setup(documentApi.create({ width: 1, height: 1, name: 'dot' }));
    paint(h.store, [[0, 0, MAGENTA]]);

    const result = await h.run({ type: 'file.save' });

    expect(result.ok).toBe(true);
    expect(h.files.downloads.map((f) => f.filename)).toEqual(['dot.pxe.json']);
    const parsed = projectApi.parse(decodeText(h.files.downloads[0].bytes));
    expect(parsed.ok && toRows(documentApi.celAt(parsed.doc, 0, 0))).toEqual(['M']);
    expect(h.store.getState().notice?.level).toBe('info');
  });

  it('내려받기가 예외를 던지면 예외가 밖으로 나오지 않고 ok false와 message를 돌려주며 dirty는 그대로다', async () => {
    const h = setup();
    paint(h.store, [[0, 0, BLACK]]);
    const failing = fileActionsApi.create({
      store: h.store,
      dispatchCore: h.dispatch,
      dialogs: fakeDialogs(h.script).api,
      files: {
        download: () => {
          throw new Error('디스크가 가득 찼습니다');
        },
        pickText: async () => null,
      },
      storage: h.storage,
      hideBanner: () => {},
    });

    const result = await failing({ type: 'file.save' });

    expect(result).toEqual({ ok: false, message: '디스크가 가득 찼습니다' });
    expect(h.store.getState().dirty).toBe(true);
    expect(h.store.getState().notice?.level).toBe('error');
  });
});

// ─────────────────────────────────────────────────────────────
// file.new
// ─────────────────────────────────────────────────────────────

describe('file.new', () => {
  it('dirty인 저장소에서 file.new를 실행하고 confirm이 false면 문서가 그대로이고 ok false다. confirm true와 newDocument {width:16,height:16}이면 문서가 16×16이 된다', async () => {
    const h = setup();
    paint(h.store, [[2, 3, BLACK]]);
    const before = h.store.getState().doc;
    const hashBefore = bufferApi.hash(activeCel(h.store));

    h.script.confirm = false;
    h.script.newDocument = { width: 16, height: 16 };
    const cancelled = await h.run({ type: 'file.new' });

    expect(cancelled.ok).toBe(false);
    expect(h.dialogs.confirms.map((c) => c.message)).toEqual(['저장하지 않은 변경이 있습니다. 새 문서를 만들까요?']);
    expect(h.dialogs.newDocument).toEqual([]);
    expect(h.store.getState().doc).toBe(before);
    expect(bufferApi.hash(activeCel(h.store))).toBe(hashBefore);
    expect(h.store.getState().dirty).toBe(true);

    h.script.confirm = true;
    const created = await h.run({ type: 'file.new' });

    expect(created.ok).toBe(true);
    // 새 문서 대화상자의 초기값은 현재 문서 크기다
    expect(h.dialogs.newDocument).toEqual([{ width: 32, height: 32 }]);
    const doc = h.store.getState().doc;
    expect([doc.width, doc.height]).toEqual([16, 16]);
    expect(bufferApi.isEmpty(activeCel(h.store))).toBe(true);
    expect(h.store.getState().dirty).toBe(false);
  });

  it('dirty가 아니면 묻지 않고, 새 문서 대화상자를 취소하면 ok false이고 문서가 그대로다', async () => {
    const h = setup();
    const before = h.store.getState().doc;
    h.script.newDocument = null;

    const result = await h.run({ type: 'file.new' });

    expect(result.ok).toBe(false);
    expect(h.dialogs.confirms).toEqual([]);
    expect(h.dialogs.newDocument).toHaveLength(1);
    expect(h.store.getState().doc).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────
// file.open
// ─────────────────────────────────────────────────────────────

describe('file.open', () => {
  it("version 2 프로젝트 텍스트로 file.open을 실행하면 dialogs.message가 level 'error'로 불리고 문서가 그대로다", async () => {
    const h = setup();
    paint(h.store, [[1, 1, CYAN]]);
    const before = h.store.getState().doc;
    const hashBefore = bufferApi.hash(activeCel(h.store));
    const v2 = JSON.stringify({ ...JSON.parse(runnerProjectText().text), version: 2 });
    h.picks.push({ name: 'runner.pxe.json', text: v2 });

    const result = await h.run({ type: 'file.open' });

    expect(result.ok).toBe(false);
    expect(h.dialogs.messages).toHaveLength(1);
    expect(h.dialogs.messages[0].level).toBe('error');
    // 오류 문구에 파일의 version 값이 들어간다
    expect(h.dialogs.messages[0].text).toContain('2');
    expect(h.store.getState().doc).toBe(before);
    expect(h.store.getState().doc.width).toBe(32);
    expect(bufferApi.hash(activeCel(h.store))).toBe(hashBefore);
  });

  it('깨진 JSON을 열면 오류 대화상자를 보이고 문서가 그대로다', async () => {
    const h = setup();
    const before = h.store.getState().doc;
    h.picks.push({ name: 'broken.pxe.json', text: '{"format":' });

    const result = await h.run({ type: 'file.open' });

    expect(result.ok).toBe(false);
    expect(h.dialogs.messages.map((m) => m.level)).toEqual(['error']);
    expect(h.store.getState().doc).toBe(before);
  });

  it('올바른 프로젝트를 열면 문서가 바뀌고 dirty가 false다. 파일 선택은 .json,.pxe.json만 받는다', async () => {
    const h = setup();
    paint(h.store, [[0, 0, BLACK]]);
    const runner = runnerProjectText();
    h.picks.push({ name: 'runner.pxe.json', text: runner.text });

    const result = await h.run({ type: 'file.open' });

    expect(result.ok).toBe(true);
    expect(h.files.accepts).toEqual(['.json,.pxe.json']);
    const doc = h.store.getState().doc;
    expect([doc.name, doc.width, doc.height]).toEqual(['runner', 8, 8]);
    expect(bufferApi.hash(activeCel(h.store))).toBe(runner.celHash);
    expect(h.store.getState().dirty).toBe(false);
    // 연 문서는 실행 취소로 되돌아가지 않는다(히스토리가 새로 만들어진다)
    expect(h.store.history.canUndo()).toBe(false);
  });

  it('dirty에서 확인을 거절하면 파일 선택 창을 열지 않고, 파일 선택을 취소하면 ok false다', async () => {
    const h = setup();
    paint(h.store, [[0, 0, BLACK]]);
    const before = h.store.getState().doc;

    h.script.confirm = false;
    const refused = await h.run({ type: 'file.open' });
    expect(refused.ok).toBe(false);
    expect(h.files.accepts).toEqual([]);

    h.script.confirm = true;
    const cancelled = await h.run({ type: 'file.open' });
    expect(cancelled.ok).toBe(false);
    expect(h.files.accepts).toEqual(['.json,.pxe.json']);
    expect(h.store.getState().doc).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────
// 내보내기
// ─────────────────────────────────────────────────────────────

describe('file.exportPng·file.exportSheet', () => {
  it('file.exportSheet는 PNG, JSON 두 파일을 이 순서로 내려받고 JSON meta.image는 PNG 파일 이름과 같다', async () => {
    const h = setup();
    h.dispatch({ type: 'frame.add' });
    h.dispatch({ type: 'frame.add' });

    const result = await h.run({ type: 'file.exportSheet' });

    expect(result.ok).toBe(true);
    // 대화상자 초기값: 배율 1, 가로 한 줄, 간격 0
    expect(h.dialogs.exportSheet).toEqual([{ scale: 1, layout: { kind: 'horizontal' }, padding: 0 }]);
    expect(h.files.downloads.map((f) => [f.filename, f.mime])).toEqual([
      ['sprite-sheet.png', 'image/png'],
      ['sprite-sheet.json', 'application/json'],
    ]);
    const json: unknown = JSON.parse(decodeText(h.files.downloads[1].bytes));
    expect(json).toMatchObject({ meta: { image: 'sprite-sheet.png', size: { w: 96, h: 32 } } });
    const png = pngApi.decode(h.files.downloads[0].bytes);
    expect([png.width, png.height]).toEqual([96, 32]);
  });

  it('시트 내보내기 대화상자를 취소하면 아무것도 내려받지 않고 ok false다', async () => {
    const h = setup();
    h.script.exportSheet = null;

    const result = await h.run({ type: 'file.exportSheet' });

    expect(result.ok).toBe(false);
    expect(h.files.downloads).toEqual([]);
  });

  it('file.exportPng는 현재 프레임을 초기값으로 묻고, 고른 배율로 확대한 PNG 하나를 내려받는다', async () => {
    const h = setup(documentApi.create({ width: 4, height: 3 }));
    h.dispatch({ type: 'frame.add' });
    h.dispatch({ type: 'frame.select', index: 1 });
    paint(h.store, [
      [0, 0, BLACK],
      [3, 2, CYAN],
    ]);
    h.script.exportPng = { scale: 2, frameIndex: 1 };

    const result = await h.run({ type: 'file.exportPng' });

    expect(result.ok).toBe(true);
    expect(h.dialogs.exportPng).toEqual([{ scale: 1, frameIndex: 1 }]);
    expect(h.files.downloads.map((f) => [f.filename, f.mime])).toEqual([['sprite@2x.png', 'image/png']]);
    expect(toRows(pngApi.decode(h.files.downloads[0].bytes))).toEqual([
      'KK......',
      'KK......',
      '........',
      '........',
      '......CC',
      '......CC',
    ]);
  });

  it('PNG 내보내기 대화상자를 취소하면 아무것도 내려받지 않는다', async () => {
    const h = setup();
    h.script.exportPng = null;

    const result = await h.run({ type: 'file.exportPng' });

    expect(result.ok).toBe(false);
    expect(h.files.downloads).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 파일 이름 줄기(fileNameApi.stem)
// ─────────────────────────────────────────────────────────────

describe('파일 이름 줄기', () => {
  it("이름이 'a:b'인 문서에서 file.save는 'a_b.pxe.json', file.exportSheet는 'a_b-sheet.png'·'a_b-sheet.json'을 내려받고 JSON meta.image는 'a_b-sheet.png'다", async () => {
    const h = setup(documentApi.create({ width: 2, height: 2, name: 'a:b' }));
    paint(h.store, [[1, 0, CYAN]]);

    const saved = await h.run({ type: 'file.save' });
    const sheet = await h.run({ type: 'file.exportSheet' });

    expect(saved.ok && sheet.ok).toBe(true);
    expect(h.files.downloads.map((f) => f.filename)).toEqual(['a_b.pxe.json', 'a_b-sheet.png', 'a_b-sheet.json']);
    const json: unknown = JSON.parse(decodeText(h.files.downloads[2].bytes));
    expect(json).toMatchObject({ meta: { image: 'a_b-sheet.png' }, frames: [{ filename: 'a_b 0.png' }] });
    // 문서 이름 자체는 바꾸지 않는다(프로젝트 파일 안 이름과 화면 표시는 원래 이름)
    expect(h.store.getState().doc.name).toBe('a:b');
    const parsed = projectApi.parse(decodeText(h.files.downloads[0].bytes));
    expect(parsed.ok && parsed.doc.name).toBe('a:b');
    expect(toRows(pngApi.decode(h.files.downloads[1].bytes))).toEqual(['.C', '..']);
  });
});

// ─────────────────────────────────────────────────────────────
// 팔레트 파일
// ─────────────────────────────────────────────────────────────

describe('palette.import·palette.export', () => {
  it('중복 1개가 있는 hex 텍스트로 palette.import를 실행하면 팔레트가 바뀌고 notice text에 건너뛴 수 1이 들어간다', async () => {
    const h = setup();
    h.picks.push({ name: 'lane.hex', text: '08f8f8\nc808f8\n#08F8F8\n' });

    const result = await h.run({ type: 'palette.import' });

    expect(result.ok).toBe(true);
    expect(h.files.accepts).toEqual(['.hex,.gpl']);
    expect(paletteHex(h.store.getState().doc)).toEqual(['#08f8f8', '#c808f8']);
    const notice = h.store.getState().notice;
    expect(notice?.level).toBe('info');
    expect(notice?.text).toContain('팔레트 2색을 불러왔습니다');
    expect(notice?.text).toContain('건너뛴 중복 1개');
    expect(notice?.text).toContain('잘못된 줄 0개');
    // 불러오기는 실행 취소 한 번으로 되돌아간다
    expect(h.dispatch({ type: 'edit.undo' }).ok).toBe(true);
    expect(h.store.getState().doc.palette).toHaveLength(15);
  });

  it('확장자를 모르는 파일이나 머리글 없는 .gpl은 오류 대화상자를 보이고 팔레트가 그대로다', async () => {
    const h = setup();
    const before = paletteHex(h.store.getState().doc);
    h.picks.push({ name: 'lane.txt', text: '08f8f8\n' });
    h.picks.push({ name: 'lane.gpl', text: '8 248 248\n' });

    const unknown = await h.run({ type: 'palette.import' });
    const noHeader = await h.run({ type: 'palette.import' });

    expect(unknown.ok).toBe(false);
    expect(noHeader.ok).toBe(false);
    expect(h.dialogs.messages.map((m) => m.level)).toEqual(['error', 'error']);
    expect(h.dialogs.messages[0].text).toContain('lane.txt');
    expect(paletteHex(h.store.getState().doc)).toEqual(before);
    expect(h.store.getState().dirty).toBe(false);
  });

  it('색이 하나도 없는 hex 파일은 적용하지 않고, 파일 선택을 취소하면 ok false다', async () => {
    const h = setup();
    h.picks.push({ name: 'empty.hex', text: '\n\n' });

    const empty = await h.run({ type: 'palette.import' });
    const cancelled = await h.run({ type: 'palette.import' });

    expect(empty.ok).toBe(false);
    expect(h.dialogs.messages.map((m) => m.level)).toEqual(['error']);
    expect(cancelled.ok).toBe(false);
    expect(h.store.getState().doc.palette).toHaveLength(15);
  });

  it("이름이 'hero/run'인 문서에서 palette.export(format 'gpl')는 'hero_run.gpl' 파일 하나를 내려받고, 이름이 공백뿐인 문서에서 palette.export(format 'hex')는 'sprite.hex'를 내려받는다", async () => {
    const hero = setup(documentApi.create({ width: 4, height: 4, name: 'hero/run' }));
    hero.dispatch({ type: 'palette.set', colors: [BLACK, CYAN] });

    const gpl = await hero.run({ type: 'palette.export', format: 'gpl' });

    expect(gpl.ok).toBe(true);
    expect(hero.files.downloads.map((f) => [f.filename, f.mime])).toEqual([['hero_run.gpl', 'text/plain']]);
    // 파일 안 Name 줄도 같은 줄기를 쓴다
    expect(decodeText(hero.files.downloads[0].bytes)).toBe(
      'GIMP Palette\nName: hero_run\nColumns: 8\n#\n8 8 8\t#080808\n8 248 248\t#08f8f8\n',
    );
    expect(hero.store.getState().doc.name).toBe('hero/run');

    // documentApi.create는 빈 이름을 'sprite'로 바꾸므로 불러온 파일처럼 이름이 공백뿐인 문서를 직접 만든다
    const blank = setup({ ...documentApi.create({ width: 4, height: 4 }), name: '   ' });
    blank.dispatch({ type: 'palette.set', colors: [MAGENTA] });

    const hex = await blank.run({ type: 'palette.export', format: 'hex' });

    expect(hex.ok).toBe(true);
    expect(blank.files.downloads.map((f) => [f.filename, f.mime])).toEqual([['sprite.hex', 'text/plain']]);
    expect(decodeText(blank.files.downloads[0].bytes)).toBe('c808f8\n');
  });

  it("palette.export는 '{문서이름}.{format}' text/plain 파일을 내려받는다", async () => {
    const h = setup();
    h.dispatch({ type: 'palette.set', colors: [CYAN, MAGENTA] });

    const hex = await h.run({ type: 'palette.export', format: 'hex' });
    const gpl = await h.run({ type: 'palette.export', format: 'gpl' });

    expect(hex.ok && gpl.ok).toBe(true);
    expect(h.files.downloads.map((f) => [f.filename, f.mime])).toEqual([
      ['sprite.hex', 'text/plain'],
      ['sprite.gpl', 'text/plain'],
    ]);
    expect(decodeText(h.files.downloads[0].bytes)).toBe('08f8f8\nc808f8\n');
    expect(decodeText(h.files.downloads[1].bytes)).toBe(
      'GIMP Palette\nName: sprite\nColumns: 8\n#\n8 248 248\t#08f8f8\n200 8 248\t#c808f8\n',
    );
  });
});

// ─────────────────────────────────────────────────────────────
// 자동 저장 복원·버리기
// ─────────────────────────────────────────────────────────────

describe('autosave.restore·autosave.discard', () => {
  function storeRecord(storage: StorageLike, project: string): void {
    const record: AutosaveRecord = { savedAt: '2026-10-14T00:00:00.000Z', revision: 7, project };
    storage.setItem(AUTOSAVE_KEY, JSON.stringify(record));
  }

  it('autosave.restore는 저장된 문서로 바꾸고 hideBanner를 한 번 부르며, 그 뒤 store dirty가 true이고 undoDepth는 0이다', async () => {
    const h = setup();
    expect(h.store.getState().dirty).toBe(false);
    const runner = runnerProjectText();
    storeRecord(h.storage, runner.text);

    const result = await h.run({ type: 'autosave.restore' });

    expect(result.ok).toBe(true);
    const doc = h.store.getState().doc;
    expect([doc.name, doc.width, doc.height]).toEqual(['runner', 8, 8]);
    expect(toRows(activeCel(h.store))).toEqual([
      'M.......',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '.......C',
    ]);
    expect(bufferApi.hash(activeCel(h.store))).toBe(runner.celHash);
    expect(h.bannerHides()).toBe(1);
    expect(h.store.getState().dirty).toBe(true);
    // 저장 안 됨 표시는 실행 취소 단계를 만들지 않는다
    expect(h.store.history.undoDepth()).toBe(0);
    expect(h.store.history.canUndo()).toBe(false);
    // 조립 코드가 hideBanner 안에서 자동 저장을 시작하므로 그때 이미 저장 안 됨 상태여야 한다
    expect(h.dirtyAtHide).toEqual([true]);
    // 복원한 기록은 지우지 않는다(파일로 저장하기 전에 다시 닫혀도 복원할 수 있게)
    expect(autosaveApi.read(h.storage)?.project).toBe(runner.text);
  });

  it('autosave.restore 뒤 file.new를 실행하면 dialogs.confirm이 한 번 불리고, confirm이 false면 복원한 문서(셀 해시)가 그대로다', async () => {
    const h = setup();
    const runner = runnerProjectText();
    storeRecord(h.storage, runner.text);
    expect((await h.run({ type: 'autosave.restore' })).ok).toBe(true);
    const restored = h.store.getState().doc;
    h.script.confirm = false;
    h.script.newDocument = { width: 16, height: 16 };

    const result = await h.run({ type: 'file.new' });

    expect(result.ok).toBe(false);
    expect(h.dialogs.confirms.map((c) => c.message)).toEqual(['저장하지 않은 변경이 있습니다. 새 문서를 만들까요?']);
    expect(h.dialogs.newDocument).toEqual([]);
    expect(h.store.getState().doc).toBe(restored);
    expect(bufferApi.hash(activeCel(h.store))).toBe(runner.celHash);
    expect(h.store.getState().dirty).toBe(true);
  });

  it('autosave.restore 뒤 file.open도 확인을 묻고, file.save를 하면 저장한 상태가 되어 다음 file.new는 묻지 않는다', async () => {
    const h = setup();
    storeRecord(h.storage, runnerProjectText().text);
    await h.run({ type: 'autosave.restore' });
    h.script.confirm = false;

    const open = await h.run({ type: 'file.open' });
    expect(open.ok).toBe(false);
    expect(h.dialogs.confirms).toHaveLength(1);
    expect(h.files.accepts).toEqual([]);

    expect((await h.run({ type: 'file.save' })).ok).toBe(true);
    expect(h.store.getState().dirty).toBe(false);
    h.script.newDocument = { width: 16, height: 16 };
    const created = await h.run({ type: 'file.new' });
    expect(created.ok).toBe(true);
    expect(h.dialogs.confirms).toHaveLength(1);
    expect(h.store.getState().doc.width).toBe(16);
  });

  it('조립 코드처럼 hideBanner에서 자동 저장을 시작하면 복원 직후에는 기록을 덮지 않고, 다음 편집 뒤 1000ms에 쓴다', async () => {
    vi.useFakeTimers();
    try {
      const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
      const storage = fakeStorage();
      const runner = runnerProjectText();
      storeRecord(storage, runner.text);
      // 조립 코드처럼 여러 번 불려도 한 번만 시작한다
      const started: AutosaveHandle[] = [];
      const run = fileActionsApi.create({
        store,
        dispatchCore: (a) => actionsApi.apply(store, a),
        dialogs: fakeDialogs({ confirm: true, newDocument: null }).api,
        files: fakeFiles([]).api,
        storage,
        hideBanner: () => {
          if (started.length === 0) started.push(autosaveApi.start(store, storage, () => {}));
        },
      });
      const setsBefore = storage.setCalls;

      expect((await run({ type: 'autosave.restore' })).ok).toBe(true);
      expect(started).toHaveLength(1);
      expect(store.getState().dirty).toBe(true);
      vi.advanceTimersByTime(5000);
      // markDirty 알림은 revision을 올리지 않으므로 자동 저장이 쓰지 않는다
      expect(storage.setCalls).toBe(setsBefore);

      paint(store, [[3, 3, BLACK]]);
      vi.advanceTimersByTime(1000);
      expect(storage.setCalls).toBe(setsBefore + 1);
      const parsed = projectApi.parse(autosaveApi.read(storage)?.project ?? '');
      expect(parsed.ok && toRows(documentApi.celAt(parsed.doc, 0, 0))).toEqual([
        'M.......',
        '........',
        '........',
        '...K....',
        '........',
        '........',
        '........',
        '.......C',
      ]);
      for (const handle of started) handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('기록이 깨졌으면 오류를 보이고 문서와 배너를 그대로 둔다. 기록이 없으면 ok false이고 배너를 숨긴다', async () => {
    const h = setup();
    const before = h.store.getState().doc;
    storeRecord(h.storage, '{"format":"pixel-editor-project"');

    const broken = await h.run({ type: 'autosave.restore' });
    expect(broken.ok).toBe(false);
    expect(h.dialogs.messages.map((m) => m.level)).toEqual(['error']);
    expect(h.store.getState().doc).toBe(before);
    expect(h.bannerHides()).toBe(0);
    // 복원하지 못했으면 저장 안 됨 표시도 하지 않는다
    expect(h.store.getState().dirty).toBe(false);

    h.storage.map.clear();
    const missing = await h.run({ type: 'autosave.restore' });
    expect(missing.ok).toBe(false);
    expect(h.store.getState().doc).toBe(before);
    expect(h.bannerHides()).toBe(1);
  });

  it('autosave.discard는 기록을 지우고 hideBanner를 부른다', async () => {
    const h = setup();
    storeRecord(h.storage, runnerProjectText().text);
    const before = h.store.getState().doc;

    const result = await h.run({ type: 'autosave.discard' });

    expect(result.ok).toBe(true);
    expect(h.storage.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(h.bannerHides()).toBe(1);
    expect(h.store.getState().doc).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────
// autosaveApi
// ─────────────────────────────────────────────────────────────

describe('autosaveApi', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T00:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function startWith(storage: StorageLike, warns: { text: string; level: NoticeLevel }[] = []) {
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const handle = autosaveApi.start(store, storage, (text, level) => {
      warns.push({ text, level });
    });
    return { store, handle, warns };
  }

  it('autosaveApi.start 뒤 문서를 바꾸고 1000ms가 지나면 storage에 그 revision이 든 AutosaveRecord가 있고, live 알림만 있었으면 쓰지 않는다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    // live 알림만 있으면 쓰지 않는다
    store.notifyLivePixels();
    store.notifyLivePixels();
    vi.advanceTimersByTime(5000);
    expect(storage.setCalls).toBe(0);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();

    paint(store, [[1, 2, CYAN]]);
    expect(store.getState().revision).toBe(1);
    vi.advanceTimersByTime(999);
    expect(storage.setCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(storage.setCalls).toBe(1);

    const record = autosaveApi.read(storage);
    expect(record?.revision).toBe(1);
    expect(record?.savedAt).toBe('2026-10-14T00:00:06.000Z');
    const parsed = projectApi.parse(record?.project ?? '');
    expect(parsed.ok && toRows(documentApi.celAt(parsed.doc, 0, 0))[2]).toBe('.C......');
    handle.stop();
  });

  it('연속 변경은 마지막 것만 1000ms 뒤에 한 번 쓴다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]);
    vi.advanceTimersByTime(500);
    paint(store, [[1, 0, BLACK]]);
    vi.advanceTimersByTime(999);
    expect(storage.setCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(storage.setCalls).toBe(1);
    expect(autosaveApi.read(storage)?.revision).toBe(2);
    handle.stop();
  });

  it('flush는 대기 중인 저장을 바로 쓰고, stop 뒤에는 쓰지 않는다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]);
    handle.flush();
    expect(storage.setCalls).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(storage.setCalls).toBe(1);
    // 대기 중인 저장이 없으면 flush는 아무것도 쓰지 않는다
    handle.flush();
    expect(storage.setCalls).toBe(1);

    paint(store, [[1, 0, BLACK]]);
    handle.stop();
    vi.advanceTimersByTime(2000);
    paint(store, [[2, 0, BLACK]]);
    vi.advanceTimersByTime(2000);
    expect(storage.setCalls).toBe(1);
  });

  it('autosaveApi.read는 키가 없거나 JSON이 잘못되었으면 null이다', () => {
    const storage = fakeStorage();
    expect(autosaveApi.read(storage)).toBeNull();

    storage.map.set(AUTOSAVE_KEY, '{not json');
    expect(autosaveApi.read(storage)).toBeNull();

    storage.map.set(AUTOSAVE_KEY, '[1,2]');
    expect(autosaveApi.read(storage)).toBeNull();

    storage.map.set(AUTOSAVE_KEY, '{"savedAt":"2026-10-14T00:00:00.000Z","revision":"3","project":"{}"}');
    expect(autosaveApi.read(storage)).toBeNull();

    storage.map.set(AUTOSAVE_KEY, '{"savedAt":"2026-10-14T00:00:00.000Z","revision":3,"project":"{}"}');
    expect(autosaveApi.read(storage)).toEqual({ savedAt: '2026-10-14T00:00:00.000Z', revision: 3, project: '{}' });

    const blocked: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {},
      removeItem: () => {},
    };
    expect(autosaveApi.read(blocked)).toBeNull();
  });

  it('autosaveApi.clear는 기록을 지운다', () => {
    const storage = fakeStorage();
    storage.map.set(AUTOSAVE_KEY, '{}');
    storage.map.set('other', 'keep');

    autosaveApi.clear(storage);

    expect([...storage.map.keys()]).toEqual(['other']);
  });

  it('storage.setItem이 예외를 던져도 예외가 밖으로 나오지 않고 onWarn이 한 번만 불린다', () => {
    let attempts = 0;
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        attempts++;
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    const { store, handle, warns } = startWith(full);

    paint(store, [[0, 0, BLACK]]);
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    paint(store, [[1, 0, BLACK]]);
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    paint(store, [[2, 0, BLACK]]);
    expect(() => handle.flush()).not.toThrow();

    expect(attempts).toBe(3);
    expect(warns).toHaveLength(1);
    expect(warns[0].level).toBe('warn');
    handle.stop();
  });

  it('문서 교체(새 문서)도 저장 대상이고 dirty만 바뀌는 저장 표시(markSaved)는 쓰지 않는다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]);
    handle.flush();
    expect(storage.setCalls).toBe(1);
    store.markSaved();
    vi.advanceTimersByTime(2000);
    expect(storage.setCalls).toBe(1);

    actionsApi.apply(store, { type: 'document.new', options: { width: 16, height: 16, name: 'next' } });
    vi.advanceTimersByTime(1000);
    expect(storage.setCalls).toBe(2);
    const parsed = projectApi.parse(autosaveApi.read(storage)?.project ?? '');
    expect(parsed.ok && [parsed.doc.name, parsed.doc.width]).toEqual(['next', 16]);
    handle.stop();
  });

  /** 활성 셀에 화소를 찍은 채 커밋하지 않은 트랜잭션(누르고 있는 획)을 돌려준다 */
  function holdStroke(store: EditorStore, pixels: readonly (readonly [number, number, RGBA])[]) {
    const s = store.getState();
    const tx = store.history.beginTransaction('누르고 있는 획');
    const cel = tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id);
    for (const [x, y, c] of pixels) bufferApi.set(cel, x, y, c);
    store.notifyLivePixels();
    return tx;
  }

  function recordRows(storage: StorageLike): string[] {
    const parsed = projectApi.parse(autosaveApi.read(storage)?.project ?? '');
    return parsed.ok ? toRows(documentApi.celAt(parsed.doc, 0, 0)) : [];
  }

  it('autosaveApi.start 뒤 획 하나를 commit하고 1000ms가 지나기 전에 새 트랜잭션을 열면 1000ms 시점에는 storage에 쓰지 않는다. 그 트랜잭션을 cancel하고 1000ms가 더 지나면 쓰며, 기록을 parse한 셀에는 취소한 화소가 없다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]); // t=0 커밋, revision 1
    vi.advanceTimersByTime(400);
    const tx = holdStroke(store, [
      [5, 5, MAGENTA],
      [6, 5, MAGENTA],
    ]);
    vi.advanceTimersByTime(600); // t=1000
    expect(storage.setCalls).toBe(0);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();

    tx.cancel();
    store.notifyLivePixels();
    vi.advanceTimersByTime(1000); // t=2000
    expect(storage.setCalls).toBe(1);
    expect(autosaveApi.read(storage)?.revision).toBe(1);
    expect(recordRows(storage)).toEqual([
      'K.......',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    handle.stop();
  });

  it('autosaveApi.start 뒤 store.markDirty()만 불렀으면 5000ms가 지나도 storage에 쓰지 않는다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);
    const changes: string[][] = [];
    store.subscribe((c) => changes.push([...c.keys]));

    store.markDirty();
    vi.advanceTimersByTime(5000);

    // markDirty가 실제로 알렸는데도 쓰지 않았다
    expect(store.getState().dirty).toBe(true);
    expect(changes).toEqual([['dirty']]);
    expect(storage.setCalls).toBe(0);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    // flush도 대기 중인 저장이 없으면 쓰지 않는다
    handle.flush();
    expect(storage.setCalls).toBe(0);
    handle.stop();
  });

  it('획을 오래 누르고 있으면 계속 미루고, 취소한 뒤 커밋된 상태를 쓴다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]); // revision 1, 1000ms 타이머
    vi.advanceTimersByTime(500);
    const tx = holdStroke(store, [[5, 5, MAGENTA]]);
    // 첫 획의 타이머가 둘째 획 도중에 울려도 쓰지 않는다
    vi.advanceTimersByTime(500);
    expect(storage.setCalls).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(storage.setCalls).toBe(0);

    tx.cancel();
    store.notifyLivePixels();
    vi.advanceTimersByTime(1000);
    expect(storage.setCalls).toBe(1);
    expect(autosaveApi.read(storage)?.revision).toBe(1);
    // 취소한 (5,5)는 기록에 없고 커밋한 (0,0)만 있다
    expect(recordRows(storage)).toEqual([
      'K.......',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    handle.stop();
  });

  it('트랜잭션 진행 중 미룬 저장은 그 획을 커밋하면 커밋 시점부터 1000ms 뒤에 한 번 쓴다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]); // revision 1, t=0
    vi.advanceTimersByTime(500);
    const tx = holdStroke(store, [[5, 5, MAGENTA]]);
    vi.advanceTimersByTime(700); // t=1200: 미룬 타이머는 t=2000에 다시 울릴 예정
    tx.commit(); // revision 2, 타이머를 t=2200으로 다시 건다
    vi.advanceTimersByTime(999);
    expect(storage.setCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(storage.setCalls).toBe(1);
    expect(autosaveApi.read(storage)?.revision).toBe(2);
    expect(recordRows(storage)).toEqual([
      'K.......',
      '........',
      '........',
      '........',
      '........',
      '.....M..',
      '........',
      '........',
    ]);
    vi.advanceTimersByTime(5000);
    expect(storage.setCalls).toBe(1);
    handle.stop();
  });

  it('flush는 획 도중에도 바로 쓰고, 그 획을 취소하면 1000ms 뒤 커밋된 상태로 다시 쓴다', () => {
    const storage = fakeStorage();
    const { store, handle } = startWith(storage);

    paint(store, [[0, 0, BLACK]]);
    const tx = holdStroke(store, [[5, 5, MAGENTA]]);
    handle.flush();
    expect(storage.setCalls).toBe(1);
    expect(recordRows(storage)[0]).toBe('K.......');

    tx.cancel();
    store.notifyLivePixels();
    vi.advanceTimersByTime(999);
    expect(storage.setCalls).toBe(1);
    vi.advanceTimersByTime(1);
    expect(storage.setCalls).toBe(2);
    expect(recordRows(storage)[5]).toBe('........');

    // stop 뒤에는 미룬 저장도 쓰지 않는다
    paint(store, [[1, 0, BLACK]]);
    const tx2 = holdStroke(store, [[6, 6, CYAN]]);
    vi.advanceTimersByTime(1000); // 획 도중이라 미룬다
    handle.stop();
    tx2.cancel();
    vi.advanceTimersByTime(5000);
    expect(storage.setCalls).toBe(2);
  });

  // ───────────── (개정 6) saveNow ─────────────

  describe('saveNow', () => {
    /** 실제 펜 도구로 누르고 있는 획을 만든다. 기본 주 색은 #080808(K)이다 */
    function penContext(store: EditorStore): ToolContext {
      return {
        getState: () => store.getState(),
        get history() {
          return store.history;
        },
        dispatch: (a) => actionsApi.apply(store, a),
        invalidate: () => store.notifyLivePixels(),
      };
    }

    function at(x: number, y: number): PointerInput {
      return { x, y, button: 0, shift: false, ctrl: false, alt: false };
    }

    it('saveNow: start 뒤 문서를 바꾸지 않고 saveNow()를 부르면 타이머를 돌리지 않아도 AUTOSAVE_KEY에 지금 revision의 기록이 있다', () => {
      const storage = fakeStorage();
      // 배너가 떠 있는 동안 한 작업처럼 start 전에 바뀐 1×1 문서
      const store = storeApi.create(documentApi.create({ width: 1, height: 1 }));
      paint(store, [[0, 0, MAGENTA]]);
      expect(store.getState().revision).toBe(1);
      const handle = autosaveApi.start(store, storage, () => {});
      // start는 바로 쓰지 않는다
      expect(storage.setCalls).toBe(0);

      handle.saveNow();

      expect(storage.setCalls).toBe(1);
      const record = autosaveApi.read(storage);
      expect(record?.revision).toBe(1);
      expect(record?.savedAt).toBe('2026-10-14T00:00:00.000Z');
      expect(recordRows(storage)).toEqual(['M']);
      // 대기 타이머를 만들지 않는다
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(1);
      handle.stop();
    });

    it('saveNow: revision이 0인 빈 문서도 바로 쓴다(revision 비교 없이)', () => {
      const storage = fakeStorage();
      const { store, handle } = startWith(storage);
      store.markDirty();

      handle.saveNow();

      expect(storage.setCalls).toBe(1);
      expect(autosaveApi.read(storage)?.revision).toBe(0);
      expect(recordRows(storage)).toEqual([
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
      ]);
      handle.stop();
    });

    it('saveNow: 대기 타이머가 있을 때 saveNow()를 부르면 바로 쓰고 타이머를 끝까지 돌려도 setItem이 모두 1번이다', () => {
      const storage = fakeStorage();
      const { store, handle } = startWith(storage);

      paint(store, [[0, 0, BLACK]]); // 1000ms 대기 타이머
      vi.advanceTimersByTime(300);
      expect(storage.setCalls).toBe(0);

      handle.saveNow();

      expect(storage.setCalls).toBe(1);
      expect(autosaveApi.read(storage)?.revision).toBe(1);
      expect(recordRows(storage)[0]).toBe('K.......');
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(1);
      // 대기 중인 저장이 남지 않았으므로 flush도 쓰지 않는다
      handle.flush();
      expect(storage.setCalls).toBe(1);
      handle.stop();
    });

    it('saveNow: 펜 트랜잭션이 열린 동안 saveNow()는 쓰지 않고, 커밋한 뒤 delayMs가 지나면 커밋한 화소가 든 기록을 쓴다', () => {
      const storage = fakeStorage();
      const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
      const handle = autosaveApi.start(store, storage, () => {}, 250);
      const ctx = penContext(store);
      const pen = createPenTool();

      pen.down(ctx, at(2, 2));
      pen.move(ctx, at(4, 2));
      expect(store.history.activeTransaction()).not.toBeNull();
      handle.saveNow();
      expect(storage.setCalls).toBe(0);
      // 누르고 있는 동안은 delayMs마다 다시 시도해도 쓰지 않는다
      vi.advanceTimersByTime(250);
      expect(storage.setCalls).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(storage.setCalls).toBe(0);

      pen.up(ctx, at(4, 2)); // t=1250 커밋, revision 1
      expect(store.history.activeTransaction()).toBeNull();
      vi.advanceTimersByTime(249);
      expect(storage.setCalls).toBe(0);
      vi.advanceTimersByTime(1);
      expect(storage.setCalls).toBe(1);
      expect(autosaveApi.read(storage)?.revision).toBe(1);
      expect(recordRows(storage)).toEqual([
        '........',
        '........',
        '..KKK...',
        '........',
        '........',
        '........',
        '........',
        '........',
      ]);
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(1);
      handle.stop();
    });

    it('saveNow: 획 도중 미룬 저장은 그 획을 취소하면 delayMs 뒤 그 시점의 커밋된 문서를 쓴다', () => {
      const storage = fakeStorage();
      const { store, handle } = startWith(storage);

      paint(store, [[0, 0, BLACK]]); // revision 1, 대기 타이머
      const tx = holdStroke(store, [[5, 5, MAGENTA]]);
      handle.saveNow(); // 대기 타이머를 지우고 1000ms 뒤 다시 시도
      expect(storage.setCalls).toBe(0);
      vi.advanceTimersByTime(1000); // 아직 누르고 있다
      expect(storage.setCalls).toBe(0);

      tx.cancel();
      store.notifyLivePixels();
      vi.advanceTimersByTime(999);
      expect(storage.setCalls).toBe(0);
      vi.advanceTimersByTime(1);
      expect(storage.setCalls).toBe(1);
      expect(autosaveApi.read(storage)?.revision).toBe(1);
      expect(recordRows(storage)).toEqual([
        'K.......',
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
      ]);
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(1);
      handle.stop();
    });

    it('saveNow: stop() 뒤 saveNow()는 쓰지 않는다', () => {
      const storage = fakeStorage();
      const { store, handle } = startWith(storage);
      paint(store, [[0, 0, BLACK]]);
      handle.stop();

      handle.saveNow();

      expect(storage.setCalls).toBe(0);
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(0);

      // 획 도중 saveNow로 미룬 저장도 stop하면 쓰지 않는다
      const other = startWith(storage);
      const tx = holdStroke(other.store, [[1, 1, CYAN]]);
      other.handle.saveNow();
      other.handle.stop();
      tx.cancel();
      vi.advanceTimersByTime(5000);
      expect(storage.setCalls).toBe(0);
      expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    });

    it('saveNow: setItem이 던지면 onWarn이 한 번만 불린다', () => {
      let attempts = 0;
      const full: StorageLike = {
        getItem: () => null,
        setItem: () => {
          attempts++;
          throw new Error('QuotaExceededError');
        },
        removeItem: () => {},
      };
      const { store, handle, warns } = startWith(full);

      expect(() => handle.saveNow()).not.toThrow();
      paint(store, [[0, 0, BLACK]]);
      expect(() => handle.saveNow()).not.toThrow();
      paint(store, [[1, 0, BLACK]]);
      expect(() => vi.advanceTimersByTime(1000)).not.toThrow();

      expect(attempts).toBe(3);
      expect(warns).toHaveLength(1);
      expect(warns[0].level).toBe('warn');
      expect(warns[0].text).toContain('자동 저장에 실패했습니다');
      handle.stop();
    });
  });
});

// ─────────────────────────────────────────────────────────────
// (개정 6) interactive false: 디버그 훅·MCP 같은 자동화 경로
// ─────────────────────────────────────────────────────────────

/** 응답할 사람이 없는 대화상자. 모든 함수가 호출을 기록하고, 응답을 기다리는 함수는 끝나지 않는 Promise를 돌려준다 */
function hangingDialogs(): { api: DialogApi; calls: string[] } {
  const calls: string[] = [];
  function never<T>(): Promise<T> {
    return new Promise<T>(() => {});
  }
  const api: DialogApi = {
    isOpen: () => {
      calls.push('isOpen');
      return false;
    },
    confirm: (message) => {
      calls.push(`confirm ${message}`);
      return never<boolean>();
    },
    message: (text, level) => {
      calls.push(`message ${level ?? ''} ${text}`);
      return never<void>();
    },
    newDocument: () => {
      calls.push('newDocument');
      return never<NewDocumentOptions | null>();
    },
    exportPng: () => {
      calls.push('exportPng');
      return never<PngExportOptions | null>();
    },
    exportSheet: () => {
      calls.push('exportSheet');
      return never<SpriteSheetOptions | null>();
    },
  };
  return { api, calls };
}

interface QuietHarness {
  readonly store: EditorStore;
  readonly run: FileActionHandler;
  readonly dialogCalls: string[];
  readonly files: FakeFiles;
  readonly storage: FakeStorage;
  readonly picks: (PickedFile | null)[];
  readonly bannerHides: () => number;
  readonly dispatch: (a: CoreAction) => ActionResult;
}

function setupQuiet(
  doc: PixelDocument = documentApi.create({ width: 32, height: 32 }),
  wrapDispatch: (inner: (a: CoreAction) => ActionResult) => (a: CoreAction) => ActionResult = (inner) => inner,
): QuietHarness {
  const store = storeApi.create(doc);
  const dispatch = (a: CoreAction): ActionResult => actionsApi.apply(store, a);
  const d = hangingDialogs();
  const picks: (PickedFile | null)[] = [];
  const files = fakeFiles(picks);
  const storage = fakeStorage();
  let hides = 0;
  const run = fileActionsApi.create({
    store,
    dispatchCore: wrapDispatch(dispatch),
    dialogs: d.api,
    files: files.api,
    storage,
    hideBanner: () => {
      hides++;
    },
    interactive: false,
  });
  return { store, run, dialogCalls: d.calls, files, storage, picks, bannerHides: () => hides, dispatch };
}

const PENDING: 'pending' = 'pending';

/** 결과가 ms 안에 오지 않으면 'pending'. 대화상자를 기다리느라 끝나지 않는 호출을 시간 초과 대신 실패로 드러낸다 */
async function settleWithin<T>(promise: Promise<T>, ms = 200): Promise<T | 'pending'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'pending'>((resolve) => {
    timer = setTimeout(() => resolve(PENDING), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function storeAutosave(storage: StorageLike, project: string): string {
  const raw = JSON.stringify({ savedAt: '2026-10-28T00:00:00.000Z', revision: 3, project });
  storage.setItem(AUTOSAVE_KEY, raw);
  return raw;
}

const NO_RECORD_MESSAGE = '복원할 자동 저장 기록이 없습니다.';

describe('interactive false(자동화 경로)', () => {
  it("interactive false, 기록 없는 저장소: autosave.restore가 끝나지 않는 가짜 dialogs.message와 관계없이 바로 끝나 {ok: false, message: '복원할 자동 저장 기록이 없습니다.'}이고, dialogs의 어떤 함수도 불리지 않았으며, hideBanner가 한 번 불렸고, state.notice가 level 'error'·같은 문구다", async () => {
    const h = setupQuiet();
    const before = h.store.getState().doc;

    const result = await settleWithin(h.run({ type: 'autosave.restore' }));

    expect(result).toEqual({ ok: false, message: NO_RECORD_MESSAGE });
    expect(h.dialogCalls).toEqual([]);
    expect(h.bannerHides()).toBe(1);
    const notice = h.store.getState().notice;
    expect([notice?.level, notice?.text]).toEqual(['error', NO_RECORD_MESSAGE]);
    // 문서와 저장 상태는 그대로다
    expect(h.store.getState().doc).toBe(before);
    expect(h.store.getState().dirty).toBe(false);
    expect(h.files.accepts).toEqual([]);
  });

  it('interactive false, 깨진 기록(project \'{"broken":true}\'): autosave.restore가 ok false이고 message에 \'자동 저장 기록을 열 수 없습니다\'가 있으며, dialogs가 불리지 않았고 hideBanner가 불리지 않았으며 문서·저장된 기록이 그대로다. 이어서 autosave.discard는 기록을 지우고 hideBanner를 부른다', async () => {
    const h = setupQuiet(documentApi.create({ width: 4, height: 3 }));
    paint(h.store, [[1, 1, CYAN]]);
    const before = h.store.getState();
    const raw = storeAutosave(h.storage, '{"broken":true}');

    const broken = await settleWithin(h.run({ type: 'autosave.restore' }));

    expect(broken).not.toBe(PENDING);
    if (broken === PENDING) return;
    expect(broken.ok).toBe(false);
    expect(broken.message).toContain('자동 저장 기록을 열 수 없습니다');
    expect(h.dialogCalls).toEqual([]);
    expect(h.bannerHides()).toBe(0);
    // 오류는 상태 표시줄 알림으로 같은 문구를 남긴다
    const notice = h.store.getState().notice;
    expect([notice?.level, notice?.text]).toEqual(['error', broken.message]);
    // 문서·기록 그대로
    expect(h.store.getState().doc).toBe(before.doc);
    expect(h.store.getState().revision).toBe(before.revision);
    expect(h.store.getState().dirty).toBe(true);
    expect(toRows(activeCel(h.store))).toEqual(['....', '.C..', '....']);
    expect(h.storage.getItem(AUTOSAVE_KEY)).toBe(raw);

    const discarded = await settleWithin(h.run({ type: 'autosave.discard' }));

    expect(discarded).toEqual({ ok: true });
    expect(h.storage.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(h.bannerHides()).toBe(1);
    expect(h.dialogCalls).toEqual([]);
    expect(h.store.getState().doc).toBe(before.doc);
    expect(toRows(activeCel(h.store))).toEqual(['....', '.C..', '....']);
  });

  it('interactive false: 정상 기록 복원은 interactive true와 같이 문서를 바꾸고 dirty로 표시한 뒤 hideBanner를 한 번 부른다', async () => {
    const h = setupQuiet();
    const runner = runnerProjectText();
    storeAutosave(h.storage, runner.text);

    const result = await settleWithin(h.run({ type: 'autosave.restore' }));

    expect(result).toEqual({ ok: true });
    expect(h.dialogCalls).toEqual([]);
    const doc = h.store.getState().doc;
    expect([doc.name, doc.width, doc.height]).toEqual(['runner', 8, 8]);
    expect(toRows(activeCel(h.store))).toEqual([
      'M.......',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '.......C',
    ]);
    expect(h.store.getState().dirty).toBe(true);
    expect(h.bannerHides()).toBe(1);
    expect(autosaveApi.read(h.storage)?.project).toBe(runner.text);
  });

  it('interactive false: 문서 교체가 실패하면 대화상자 없이 같은 문구로 오류 알림을 남기고 ok false이며 배너를 남긴다', async () => {
    const h = setupQuiet(documentApi.create({ width: 32, height: 32 }), (inner) => (a) =>
      a.type === 'document.replace' ? { ok: false, message: '문서 교체 실패(테스트)' } : inner(a),
    );
    const before = h.store.getState().doc;
    storeAutosave(h.storage, runnerProjectText().text);

    const result = await settleWithin(h.run({ type: 'autosave.restore' }));

    expect(result).toEqual({ ok: false, message: '문서 교체 실패(테스트)' });
    expect(h.dialogCalls).toEqual([]);
    const notice = h.store.getState().notice;
    expect([notice?.level, notice?.text]).toEqual(['error', '문서 교체 실패(테스트)']);
    expect(h.bannerHides()).toBe(0);
    expect(h.store.getState().doc).toBe(before);
    expect(h.store.getState().dirty).toBe(false);
  });

  it('interactive false: file.new·file.open·file.exportPng·file.exportSheet·palette.import가 각각 {ok: false, message: FILE_ACTION_NEEDS_DIALOG_MESSAGE}이고 dialogs·files.pickText·files.download가 불리지 않았으며 revision이 그대로다', async () => {
    const h = setupQuiet(documentApi.create({ width: 4, height: 3 }));
    paint(h.store, [[0, 0, BLACK]]);
    h.dispatch({ type: 'frame.add' });
    // 불렸다면 바로 고를 수 있는 파일을 넣어 둔다. 남아 있어야 pickText가 불리지 않은 것이다
    h.picks.push({ name: 'runner.pxe.json', text: runnerProjectText().text });
    h.picks.push({ name: 'lane.hex', text: '08f8f8\n' });
    const before = h.store.getState();
    const paletteBefore = paletteHex(before.doc);
    const actions: FileAction[] = [
      { type: 'file.new' },
      { type: 'file.open' },
      { type: 'file.exportPng' },
      { type: 'file.exportSheet' },
      { type: 'palette.import' },
    ];

    const results: (ActionResult | 'pending')[] = [];
    for (const action of actions) results.push(await settleWithin(h.run(action)));

    const refused = { ok: false, message: FILE_ACTION_NEEDS_DIALOG_MESSAGE };
    expect(results).toEqual([refused, refused, refused, refused, refused]);
    expect(h.dialogCalls).toEqual([]);
    expect(h.files.accepts).toEqual([]);
    expect(h.files.downloads).toEqual([]);
    expect(h.picks).toHaveLength(2);
    const after = h.store.getState();
    expect(after.revision).toBe(before.revision);
    expect(after.doc).toBe(before.doc);
    expect(after.doc.frames).toHaveLength(2);
    expect(after.dirty).toBe(true);
    // 알림도 띄우지 않는다
    expect(after.notice).toBe(before.notice);
    expect(paletteHex(after.doc)).toEqual(paletteBefore);
    expect(after.activeFrame).toBe(before.activeFrame);
    // frame.add가 새 프레임을 활성으로 두므로 그린 첫 프레임 셀을 직접 읽는다
    expect(toRows(documentApi.celAt(after.doc, 0, 0))).toEqual(['K...', '....', '....']);
  });

  it('interactive false: file.save와 palette.export는 interactive true와 같은 파일 이름·내용으로 download한다', async () => {
    const quiet = setupQuiet(documentApi.create({ width: 4, height: 3, name: 'lane' }));
    const loud = setup(documentApi.create({ width: 4, height: 3, name: 'lane' }));
    for (const h of [quiet, loud]) {
      paint(h.store, [
        [0, 0, BLACK],
        [3, 2, HALF_CYAN],
      ]);
      h.dispatch({ type: 'palette.set', colors: [CYAN, MAGENTA] });
    }
    const actions: FileAction[] = [
      { type: 'file.save' },
      { type: 'palette.export', format: 'hex' },
      { type: 'palette.export', format: 'gpl' },
    ];

    const quietResults: (ActionResult | 'pending')[] = [];
    for (const action of actions) quietResults.push(await settleWithin(quiet.run(action)));
    for (const action of actions) await loud.run(action);

    expect(quietResults).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(quiet.dialogCalls).toEqual([]);
    const describeFiles = (list: readonly ExportedFile[]) => list.map((f) => [f.filename, f.mime, decodeText(f.bytes)]);
    expect(describeFiles(quiet.files.downloads)).toEqual(describeFiles(loud.files.downloads));
    expect(quiet.files.downloads.map((f) => [f.filename, f.mime])).toEqual([
      ['lane.pxe.json', 'application/json'],
      ['lane.hex', 'text/plain'],
      ['lane.gpl', 'text/plain'],
    ]);
    expect(decodeText(quiet.files.downloads[1].bytes)).toBe('08f8f8\nc808f8\n');
    expect(decodeText(quiet.files.downloads[2].bytes)).toBe(
      'GIMP Palette\nName: lane\nColumns: 8\n#\n8 248 248\t#08f8f8\n200 8 248\t#c808f8\n',
    );
    const parsed = projectApi.parse(decodeText(quiet.files.downloads[0].bytes));
    expect(parsed.ok && toRows(documentApi.celAt(parsed.doc, 0, 0))).toEqual(['K...', '....', '...H']);
    // 저장 상태 표시도 interactive true와 같다
    expect(quiet.store.getState().dirty).toBe(false);
    expect(quiet.store.getState().notice?.level).toBe('info');
  });

  it('interactive false: 내려받기가 예외를 던지면 대화상자 없이 오류 알림과 ok false를 돌려주고 dirty는 그대로다', async () => {
    const store = storeApi.create(documentApi.create({ width: 2, height: 2 }));
    paint(store, [[0, 0, BLACK]]);
    const d = hangingDialogs();
    const run = fileActionsApi.create({
      store,
      dispatchCore: (a) => actionsApi.apply(store, a),
      dialogs: d.api,
      files: {
        download: () => {
          throw new Error('디스크가 가득 찼습니다');
        },
        pickText: async () => null,
      },
      storage: fakeStorage(),
      hideBanner: () => {},
      interactive: false,
    });

    const result = await settleWithin(run({ type: 'file.save' }));

    expect(result).toEqual({ ok: false, message: '디스크가 가득 찼습니다' });
    expect(d.calls).toEqual([]);
    expect(store.getState().notice?.level).toBe('error');
    expect(store.getState().dirty).toBe(true);
  });

  it("interactive를 생략하거나 true로 주면 지금 동작과 같다: 기록 없는 복원은 dialogs.message('복원할 자동 저장 기록이 없습니다.', 'error')를 부르고, 대화상자가 필요한 액션도 대화상자를 연다", async () => {
    const omitted = setup();

    const missing = await omitted.run({ type: 'autosave.restore' });

    expect(missing).toEqual({ ok: false, message: NO_RECORD_MESSAGE });
    expect(omitted.dialogs.messages).toEqual([{ text: NO_RECORD_MESSAGE, level: 'error' }]);
    expect(omitted.bannerHides()).toBe(1);

    const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
    const d = fakeDialogs({ confirm: true, newDocument: { width: 16, height: 16 } });
    const files = fakeFiles([{ name: 'lane.hex', text: '08f8f8\nc808f8\n' }]);
    let hides = 0;
    const run = fileActionsApi.create({
      store,
      dispatchCore: (a) => actionsApi.apply(store, a),
      dialogs: d.api,
      files: files.api,
      storage: fakeStorage(),
      hideBanner: () => {
        hides++;
      },
      interactive: true,
    });

    expect(await run({ type: 'autosave.restore' })).toEqual({ ok: false, message: NO_RECORD_MESSAGE });
    expect(d.log.messages).toEqual([{ text: NO_RECORD_MESSAGE, level: 'error' }]);
    expect(hides).toBe(1);
    expect((await run({ type: 'file.new' })).ok).toBe(true);
    expect(d.log.newDocument).toEqual([{ width: 32, height: 32 }]);
    expect(store.getState().doc.width).toBe(16);
    expect((await run({ type: 'palette.import' })).ok).toBe(true);
    expect(files.accepts).toEqual(['.hex,.gpl']);
    expect(paletteHex(store.getState().doc)).toEqual(['#08f8f8', '#c808f8']);
  });
});

// ─────────────────────────────────────────────────────────────
// browserFilesApi: DOM을 가짜 객체로 바꿔 순서만 확인한다(실제 내려받기는 브라우저 검토 대상)
// ─────────────────────────────────────────────────────────────

describe('browserFilesApi', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('download는 Blob object URL을 단 <a download>를 클릭한 뒤 URL을 해제한다', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const anchor = {
      href: '',
      download: '',
      style: { display: '' },
      click: () => {
        events.push(`click ${anchor.download} ${anchor.href} ${anchor.style.display}`);
      },
      remove: () => {
        events.push('remove');
      },
    };
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        events.push(`create ${tag}`);
        return anchor;
      },
      body: {
        append: () => {
          events.push('append');
        },
      },
    });
    const blobs: (Blob | MediaSource)[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      blobs.push(obj);
      return 'blob:fake/1';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    browserFilesApi.create().download({ filename: 'sprite.png', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) });

    expect(events).toEqual(['create a', 'append', 'click sprite.png blob:fake/1 none', 'remove']);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:fake/1');
    const blob = blobs[0];
    expect(blob instanceof Blob).toBe(true);
    if (!(blob instanceof Blob)) return;
    expect(blob.type).toBe('image/png');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  interface FakeFile {
    readonly name: string;
    text(): Promise<string>;
  }

  /** 숨긴 file 입력칸 가짜. click하면 behave가 change나 cancel을 보낸다 */
  function stubFileInput(behave: (fire: (type: string) => void, choose: (f: FakeFile | null) => void) => void) {
    const listeners = new Map<string, () => void>();
    let chosen: FakeFile | null = null;
    const state = { removed: false, appended: false };
    const input = {
      type: '',
      accept: '',
      style: { display: '' },
      get files() {
        return { item: (i: number) => (i === 0 ? chosen : null) };
      },
      addEventListener: (type: string, fn: () => void) => {
        listeners.set(type, fn);
      },
      click: () => {
        behave(
          (type) => listeners.get(type)?.(),
          (f) => {
            chosen = f;
          },
        );
      },
      remove: () => {
        state.removed = true;
      },
    };
    vi.stubGlobal('document', {
      createElement: () => input,
      body: {
        append: () => {
          state.appended = true;
        },
      },
    });
    return { input, state };
  }

  it('pickText는 고른 파일의 이름과 텍스트를 돌려주고 입력칸을 치운다', async () => {
    const { input, state } = stubFileInput((fire, choose) => {
      choose({ name: 'lane.gpl', text: async () => 'GIMP Palette\n' });
      fire('change');
    });

    const picked = await browserFilesApi.create().pickText('.hex,.gpl');

    expect(picked).toEqual({ name: 'lane.gpl', text: 'GIMP Palette\n' });
    expect([input.type, input.accept]).toEqual(['file', '.hex,.gpl']);
    expect(state).toEqual({ appended: true, removed: true });
  });

  it('pickText는 파일 없이 change가 오거나 선택 창을 닫으면(cancel) null이다', async () => {
    stubFileInput((fire) => fire('change'));
    expect(await browserFilesApi.create().pickText('.json')).toBeNull();

    const { state } = stubFileInput((fire) => fire('cancel'));
    expect(await browserFilesApi.create().pickText('.json')).toBeNull();
    expect(state.removed).toBe(true);
  });
});
