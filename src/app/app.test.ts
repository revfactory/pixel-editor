// app-main 항목 테스트: 도구 등록부, 디스패처, 화면 없는 조립(자동 저장 배너 흐름), 조립 도우미, 배포 빌드.
// 화소 기대값은 ASCII 격자로 직접 적는다(구현과 같은 계산으로 만들지 않는다).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import { DEFAULT_TOOL_OPTIONS, FILE_ACTION_TYPES, TOOL_IDS } from '../core/types';
import type { Action, ActionResult, EditorState, FileAction, PixelBuffer, PixelDocument, RGBA, StoreChange } from '../core/types';
import { DEBUG_AUTOSAVE_NONE } from '../debug/types';
import { projectApi } from '../io/project';
import { createAppCore, fitViewPatch, formatSavedAt, needsFit, overlayFor, restoreBannerText, RESTORE_BANNER_NOTE } from '../main';
import type { AppCore, RestoreBanner } from '../main';
import type { CanvasMetrics } from '../render/types';
import { toolRegistryApi } from '../tools/registry';
import type { PointerInput } from '../tools/types';
import type { DialogApi, Dispatch } from '../ui/types';
import { dispatcherApi } from './dispatcher';
import { AUTOSAVE_KEY, FILE_ACTION_NEEDS_DIALOG_MESSAGE } from './types';
import type { AutosaveRecord, BrowserFiles, FileActionHandler, StorageLike } from './types';

// ─────────────────────────────────────────────────────────────
// 도우미
// ─────────────────────────────────────────────────────────────

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808 (기본 주 색)
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 };
const LEGEND: Readonly<Record<string, RGBA>> = { '.': CLEAR, K: BLACK, C: CYAN };

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const rows: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit ? hit[0] : '?';
    }
    rows.push(line);
  }
  return rows;
}

function firstCel(doc: PixelDocument): PixelBuffer {
  return documentApi.celAt(doc, 0, 0);
}

/** localStorage 대신 쓰는 메모리 저장소. setItem 횟수로 자동 저장이 몇 번 썼는지 센다 */
class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  setCalls = 0;
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.setCalls++;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

/** 기록용 가짜 배너. 버튼을 누르는 대신 show가 받은 dispatch로 액션을 보낸다 */
class FakeBanner implements RestoreBanner {
  readonly shown: string[] = [];
  hides = 0;
  visible = false;
  dispatch: Dispatch | null = null;
  show(text: string, dispatch: Dispatch): void {
    this.shown.push(text);
    this.dispatch = dispatch;
    this.visible = true;
  }
  hide(): void {
    this.hides++;
    this.visible = false;
  }
  async click(action: Action): Promise<ActionResult> {
    if (this.dispatch === null) throw new Error('배너가 보인 적이 없다');
    return this.dispatch(action);
  }
}

/** 열린 대화상자를 기록하는 가짜. 자동 저장 배너 흐름에서는 대화상자(모달)가 열리지 않아야 한다 */
function fakeDialogs(opened: string[]): DialogApi {
  return {
    isOpen: () => false,
    confirm: async (message) => {
      opened.push(`confirm:${message}`);
      return true;
    },
    message: async (text) => {
      opened.push(`message:${text}`);
    },
    newDocument: async () => {
      opened.push('newDocument');
      return null;
    },
    exportPng: async () => {
      opened.push('exportPng');
      return null;
    },
    exportSheet: async () => {
      opened.push('exportSheet');
      return null;
    },
  };
}

const FAKE_FILES: BrowserFiles = {
  download: () => undefined,
  pickText: async () => null,
};

interface Harness {
  readonly core: AppCore;
  readonly storage: MemoryStorage;
  readonly banner: FakeBanner;
  readonly opened: string[];
}

function makeHarness(storage: MemoryStorage, doc: PixelDocument = documentApi.create({ width: 8, height: 8 })): Harness {
  const banner = new FakeBanner();
  const opened: string[] = [];
  const core = createAppCore({ doc, storage, dialogs: fakeDialogs(opened), files: FAKE_FILES, banner });
  return { core, storage, banner, opened };
}

/** 실제 펜 도구 객체와 조립 코드의 ToolContext로 점 하나를 찍는다(캔버스 입력과 같은 경로) */
function penDot(core: AppCore, x: number, y: number): void {
  const p: PointerInput = { x, y, button: 0, shift: false, ctrl: false, alt: false };
  core.tools.pen.down(core.toolContext, p);
  core.tools.pen.up(core.toolContext, p);
}

/** 이전 세션이 남긴 자동 저장 기록: 4×4 'old-run', (1,1)에 시안 화소 하나, revision 7 */
function previousSessionRecord(): string {
  const doc = documentApi.create({ width: 4, height: 4, name: 'old-run' });
  bufferApi.set(firstCel(doc), 1, 1, CYAN);
  const record: AutosaveRecord = { savedAt: '2026-10-14T03:00:00.000Z', revision: 7, project: projectApi.serialize(doc) };
  return JSON.stringify(record);
}

function storedRecord(storage: StorageLike): AutosaveRecord | null {
  const text = storage.getItem(AUTOSAVE_KEY);
  if (text === null) return null;
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) return null;
  if (!('savedAt' in raw) || !('revision' in raw) || !('project' in raw)) return null;
  const { savedAt, revision, project } = raw;
  if (typeof savedAt !== 'string' || typeof revision !== 'number' || typeof project !== 'string') return null;
  return { savedAt, revision, project };
}

function storedDoc(storage: StorageLike): PixelDocument {
  const record = storedRecord(storage);
  if (record === null) throw new Error('자동 저장 기록이 없다');
  const parsed = projectApi.parse(record.project);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.doc;
}

// ─────────────────────────────────────────────────────────────
// 도구 등록부
// ─────────────────────────────────────────────────────────────

describe('toolRegistryApi', () => {
  it('toolRegistryApi.create()는 TOOL_IDS의 모든 id에 대해 tool.id가 같은 도구를 가진다', () => {
    const registry = toolRegistryApi.create();
    expect(TOOL_IDS).toHaveLength(9);
    for (const id of TOOL_IDS) {
      expect(registry[id].id).toBe(id);
    }
    expect(Object.keys(registry).sort()).toEqual([
      'ellipse',
      'eraser',
      'eyedropper',
      'fill',
      'line',
      'move',
      'pen',
      'rect',
      'select',
    ]);
  });

  it('create()는 부를 때마다 도구 객체를 새로 만들고, 한 등록부 안의 도구 아홉 개는 모두 다른 객체다', () => {
    const a = toolRegistryApi.create();
    const b = toolRegistryApi.create();
    for (const id of TOOL_IDS) expect(a[id]).not.toBe(b[id]);
    expect(new Set(TOOL_IDS.map((id) => a[id])).size).toBe(9);
  });

  it('등록부는 고정되어 도구 객체를 바꿔 끼울 수 없다', () => {
    expect(Object.isFrozen(toolRegistryApi.create())).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// 디스패처
// ─────────────────────────────────────────────────────────────

/** FILE_ACTION_TYPES의 type마다 액션 하나. 손으로 적고, 아래 테스트가 계약 목록과 같은 집합인지 확인한다 */
const FILE_ACTIONS: readonly FileAction[] = [
  { type: 'file.new' },
  { type: 'file.open' },
  { type: 'file.save' },
  { type: 'file.exportPng' },
  { type: 'file.exportSheet' },
  { type: 'palette.import' },
  { type: 'palette.export', format: 'gpl' },
  { type: 'autosave.restore' },
  { type: 'autosave.discard' },
];

function recordingFiles(received: FileAction[]): FileActionHandler {
  return async (action) => {
    received.push(action);
    return { ok: true, message: `가짜 처리기: ${action.type}` };
  };
}

describe('dispatcherApi', () => {
  it('dispatcherApi.create로 만든 디스패처는 FILE_ACTION_TYPES의 type을 가짜 파일 처리기로 보내고, tool.select는 actionsApi로 보내 state.tool을 바꾼다', async () => {
    expect(FILE_ACTIONS.map((a) => a.type).sort()).toEqual([...FILE_ACTION_TYPES].sort());
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const received: FileAction[] = [];
    const dispatch = dispatcherApi.create(store, recordingFiles(received));

    for (const action of FILE_ACTIONS) {
      const result = dispatch(action);
      expect(result).toBeInstanceOf(Promise);
      expect(await result).toEqual({ ok: true, message: `가짜 처리기: ${action.type}` });
    }
    expect(received).toEqual([
      { type: 'file.new' },
      { type: 'file.open' },
      { type: 'file.save' },
      { type: 'file.exportPng' },
      { type: 'file.exportSheet' },
      { type: 'palette.import' },
      { type: 'palette.export', format: 'gpl' },
      { type: 'autosave.restore' },
      { type: 'autosave.discard' },
    ]);

    expect(store.getState().tool).toBe('pen');
    const result = dispatch({ type: 'tool.select', tool: 'fill' });
    // CoreAction은 Promise가 아닌 결과를 바로 돌려준다
    expect(result).toEqual({ ok: true });
    expect(store.getState().tool).toBe('fill');
    expect(received).toHaveLength(9);
  });

  it('CoreAction(color.swap, notice.show, view.toggleGrid)은 파일 처리기로 가지 않고 상태를 바꾼다', () => {
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const received: FileAction[] = [];
    const dispatch = dispatcherApi.create(store, recordingFiles(received));

    dispatch({ type: 'color.swap' });
    dispatch({ type: 'notice.show', level: 'warn', text: '시험 알림' });
    dispatch({ type: 'view.toggleGrid' });

    const s = store.getState();
    expect(s.primary).toEqual({ r: 0xf8, g: 0xf8, b: 0xf8, a: 255 });
    expect(s.secondary).toEqual({ r: 0x08, g: 0x08, b: 0x08, a: 255 });
    expect(s.notice?.text).toBe('시험 알림');
    expect(s.view.showGrid).toBe(false);
    expect(received).toEqual([]);
  });

  it('파일 처리기가 예외를 던지거나 Promise를 거부해도 디스패처는 예외 없이 ok=false 결과를 돌려준다', async () => {
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const throwing = dispatcherApi.create(store, () => {
      throw new Error('동기 실패');
    });
    const r1 = await throwing({ type: 'file.save' });
    expect(r1.ok).toBe(false);
    expect(r1.message).toContain('동기 실패');

    const rejecting = dispatcherApi.create(store, () => Promise.reject(new Error('비동기 실패')));
    const r2 = await rejecting({ type: 'file.open' });
    expect(r2.ok).toBe(false);
    expect(r2.message).toContain('비동기 실패');
  });

  it('자동화가 넘긴 타입 밖 값(null, 모르는 type)도 예외 없이 ok=false로 끝난다', async () => {
    const store = storeApi.create(documentApi.create({ width: 8, height: 8 }));
    const received: FileAction[] = [];
    const dispatch = dispatcherApi.create(store, recordingFiles(received));
    // JSON.parse 결과는 디버그 훅이 브라우저 자동화에서 받는 값과 같은 형태다
    const unknownType = await dispatch(JSON.parse('{"type":"no.such.action"}'));
    expect(unknownType.ok).toBe(false);
    const nullAction = await dispatch(JSON.parse('null'));
    expect(nullAction.ok).toBe(false);
    expect(received).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// 화면 없는 조립: 자동 저장과 복원 배너
// ─────────────────────────────────────────────────────────────

describe('createAppCore 자동 저장·복원 배너', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('(브라우저) 자동 저장 기록이 있는 상태로 새로 고침하면 모달이 아닌 복원 배너가 보이고, 배너 문구에 \'복원하거나 버리기 전에는 자동 저장하지 않습니다\'가 들어 있다', () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner, opened } = makeHarness(storage);

    core.startAutosave();

    expect(banner.shown).toHaveLength(1);
    expect(banner.visible).toBe(true);
    expect(banner.shown[0].startsWith('저장하지 않은 이전 작업이 있습니다(')).toBe(true);
    expect(banner.shown[0]).toContain('복원하거나 버리기 전에는 자동 저장하지 않습니다');
    // 모달 대화상자는 열리지 않는다
    expect(opened).toEqual([]);
    expect(core.isAutosaveRunning()).toBe(false);
  });

  it('(브라우저) 배너가 보이는 동안 캔버스에 그리고 2초 기다려도 localStorage \'pxe.autosave.v1\' 값이 새로 고침 직후와 같다', () => {
    const storage = new MemoryStorage();
    const before = previousSessionRecord();
    storage.map.set(AUTOSAVE_KEY, before);
    const { core } = makeHarness(storage);
    core.startAutosave();

    penDot(core, 3, 3);
    penDot(core, 4, 3);
    expect(core.store.getState().revision).toBe(2);
    vi.advanceTimersByTime(2000);

    expect(storage.getItem(AUTOSAVE_KEY)).toBe(before);
    expect(storage.setCalls).toBe(0);
  });

  it('(브라우저) [복원]을 누르면 저장된 문서로 바뀌고 배너가 사라지며 메뉴 막대 문서 이름 옆에 저장 안 됨 표시(\'*\')가 보인다. 이어서 그림을 그리면 1초 뒤 기록의 revision이 바뀐다', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner, opened } = makeHarness(storage);
    core.startAutosave();
    // 배너가 떠 있는 동안 그린 획(revision 1)은 복원으로 사라진다
    penDot(core, 0, 0);

    const result = await banner.click({ type: 'autosave.restore' });

    expect(result).toEqual({ ok: true });
    expect(opened).toEqual([]);
    expect(banner.visible).toBe(false);
    expect(banner.hides).toBe(1);
    const s = core.store.getState();
    expect(s.doc.name).toBe('old-run');
    expect(toRows(firstCel(s.doc))).toEqual([
      '....',
      '.C..',
      '....',
      '....',
    ]);
    // 메뉴 막대의 '*'는 state.dirty로 그린다(ui/shell.ts documentTitle·dirtyEl)
    expect(s.dirty).toBe(true);
    expect(core.isAutosaveRunning()).toBe(true);
    // 복원 직후에는 기록을 다시 쓰지 않는다(옛 기록 revision 7 그대로)
    expect(storedRecord(storage)?.revision).toBe(7);

    penDot(core, 2, 2);
    vi.advanceTimersByTime(999);
    expect(storedRecord(storage)?.revision).toBe(7);
    vi.advanceTimersByTime(1);

    // 시작 0 → 배너 중 획 1 → 복원(문서 교체) 2 → 복원 뒤 획 3
    expect(storedRecord(storage)?.revision).toBe(3);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      '....',
      '.C..',
      '..K.',
      '....',
    ]);
  });

  it('(브라우저) [버리기]를 누르면 기록이 지워지고 배너가 사라진다. 이어서 그림을 그리면 1초 뒤 새 기록이 생긴다', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner } = makeHarness(storage, documentApi.create({ width: 3, height: 3, name: 'fresh' }));
    core.startAutosave();

    const result = await banner.click({ type: 'autosave.discard' });

    expect(result).toEqual({ ok: true });
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(banner.visible).toBe(false);
    expect(core.isAutosaveRunning()).toBe(true);
    // 버리기는 지금 문서를 그대로 둔다
    expect(core.store.getState().doc.name).toBe('fresh');

    penDot(core, 1, 0);
    vi.advanceTimersByTime(999);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    vi.advanceTimersByTime(1);

    expect(storedRecord(storage)?.revision).toBe(1);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      '.K.',
      '...',
      '...',
    ]);
  });

  it('(브라우저) 자동 저장 기록이 없으면 배너가 보이지 않고, 그림을 그리면 1초 뒤 기록이 생긴다', () => {
    const storage = new MemoryStorage();
    const { core, banner } = makeHarness(storage, documentApi.create({ width: 2, height: 2 }));
    core.startAutosave();

    expect(banner.shown).toEqual([]);
    expect(banner.visible).toBe(false);
    expect(core.isAutosaveRunning()).toBe(true);

    penDot(core, 1, 1);
    vi.advanceTimersByTime(999);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    vi.advanceTimersByTime(1);

    expect(storedRecord(storage)?.revision).toBe(1);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      '..',
      '.K',
    ]);
  });

  it('hideBanner가 여러 번 불려도([복원] 뒤 [버리기]) 자동 저장은 한 번만 시작해 변경 하나에 한 번만 쓴다', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner } = makeHarness(storage);
    core.startAutosave();

    await banner.click({ type: 'autosave.restore' });
    await banner.click({ type: 'autosave.discard' });
    expect(banner.hides).toBe(2);
    expect(storage.setCalls).toBe(0);

    penDot(core, 0, 0);
    vi.advanceTimersByTime(1000);
    expect(storage.setCalls).toBe(1);
  });

  it('자동 저장 기록이 깨져 복원할 수 없으면 오류를 알리고 배너를 남기며 자동 저장을 시작하지 않는다. 이어서 [버리기]를 고를 수 있다', async () => {
    const storage = new MemoryStorage();
    const broken: AutosaveRecord = { savedAt: '2026-10-14T03:00:00.000Z', revision: 4, project: '{"format":"other"}' };
    storage.map.set(AUTOSAVE_KEY, JSON.stringify(broken));
    const { core, banner, opened } = makeHarness(storage);
    core.startAutosave();

    const result = await banner.click({ type: 'autosave.restore' });

    expect(result.ok).toBe(false);
    expect(opened).toHaveLength(1);
    expect(opened[0].startsWith('message:자동 저장 기록을 열 수 없습니다')).toBe(true);
    expect(banner.visible).toBe(true);
    expect(core.isAutosaveRunning()).toBe(false);

    const discarded = await banner.click({ type: 'autosave.discard' });
    expect(discarded).toEqual({ ok: true });
    expect(banner.visible).toBe(false);
    expect(core.isAutosaveRunning()).toBe(true);
  });

  it('flushAutosave는 1초를 기다리지 않고 대기 중인 자동 저장을 바로 쓴다(페이지를 떠날 때). 시작 전에는 아무것도 쓰지 않는다', () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const banner = makeHarness(storage);
    banner.core.startAutosave();
    penDot(banner.core, 0, 0);
    banner.core.flushAutosave();
    expect(storage.setCalls).toBe(0);

    const empty = new MemoryStorage();
    const { core } = makeHarness(empty, documentApi.create({ width: 2, height: 2 }));
    core.startAutosave();
    penDot(core, 0, 1);
    core.flushAutosave();
    expect(storedRecord(empty)?.revision).toBe(1);
    expect(toRows(firstCel(storedDoc(empty)))).toEqual([
      '..',
      'K.',
    ]);
  });

  it('조립 코드의 ToolContext는 저장소의 현재 히스토리를 쓰고, 획 하나가 실행 취소 한 단계다(문서 교체 뒤에도)', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner } = makeHarness(storage);
    core.startAutosave();
    await banner.click({ type: 'autosave.restore' });

    expect(core.toolContext.history).toBe(core.store.history);
    const before = bufferApi.clone(firstCel(core.store.getState().doc));
    penDot(core, 3, 0);
    expect(toRows(firstCel(core.store.getState().doc))).toEqual([
      '...K',
      '.C..',
      '....',
      '....',
    ]);
    expect(core.dispatch({ type: 'edit.undo' })).toEqual({ ok: true });
    expect(bufferApi.equals(firstCel(core.store.getState().doc), before)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// (개정 6) 자동화 디스패처, 배너 상태, 배너 중 작업 기록
// ─────────────────────────────────────────────────────────────

/** 모든 함수 호출(isOpen 포함)을 기록하는 가짜 대화상자. 자동화 경로에서는 이 목록이 비어 있어야 한다 */
function recordingDialogs(calls: string[]): DialogApi {
  return {
    isOpen: () => {
      calls.push('dialogs.isOpen');
      return false;
    },
    confirm: async (message) => {
      calls.push(`dialogs.confirm:${message}`);
      return true;
    },
    message: async (text, level) => {
      calls.push(`dialogs.message:${String(level)}:${text}`);
    },
    newDocument: async () => {
      calls.push('dialogs.newDocument');
      return null;
    },
    exportPng: async () => {
      calls.push('dialogs.exportPng');
      return null;
    },
    exportSheet: async () => {
      calls.push('dialogs.exportSheet');
      return null;
    },
  };
}

/** 파일 선택 창·내려받기 호출을 기록하는 가짜 */
function recordingBrowserFiles(calls: string[]): BrowserFiles {
  return {
    download: (file) => {
      calls.push(`files.download:${file.filename}`);
    },
    pickText: async (accept) => {
      calls.push(`files.pickText:${accept}`);
      return null;
    },
  };
}

interface AutomationHarness {
  readonly core: AppCore;
  readonly storage: MemoryStorage;
  readonly banner: FakeBanner;
  /** 대화상자·파일 선택 창·내려받기 호출 기록 */
  readonly calls: string[];
}

function makeAutomationHarness(storage: MemoryStorage, doc: PixelDocument = documentApi.create({ width: 4, height: 4, name: 'fresh' })): AutomationHarness {
  const banner = new FakeBanner();
  const calls: string[] = [];
  const core = createAppCore({ doc, storage, dialogs: recordingDialogs(calls), files: recordingBrowserFiles(calls), banner });
  return { core, storage, banner, calls };
}

function pointerAt(x: number, y: number): PointerInput {
  return { x, y, button: 0, shift: false, ctrl: false, alt: false };
}

const NO_RECORD_MESSAGE = '복원할 자동 저장 기록이 없습니다.';
const PREVIOUS_SAVED_AT = '2026-10-14T03:00:00.000Z';

/** 깨진 자동 저장 기록(JSON은 맞지만 프로젝트 문자열을 해석할 수 없다) */
function brokenRecord(): string {
  const r: AutosaveRecord = { savedAt: '2026-10-14T04:00:00.000Z', revision: 4, project: '{"format":"other"}' };
  return JSON.stringify(r);
}

describe('(개정 6) 자동화 디스패처와 화면 디스패처의 대화상자 차이', () => {
  it("기록 없는 저장소: core.automationDispatch({type: 'autosave.restore'})가 가짜 dialogs의 어떤 함수도 부르지 않고 {ok: false, message: '복원할 자동 저장 기록이 없습니다.'}다. 같은 상태에서 core.dispatch는 dialogs.message를 부른다", async () => {
    const storage = new MemoryStorage();
    const { core, banner, calls } = makeAutomationHarness(storage);
    core.startAutosave();
    expect(banner.shown).toEqual([]);

    const auto = await core.automationDispatch({ type: 'autosave.restore' });

    expect(auto).toEqual({ ok: false, message: '복원할 자동 저장 기록이 없습니다.' });
    expect(calls).toEqual([]);
    // 대화상자 대신 상태 표시줄 오류 알림으로 알린다
    const notice = core.store.getState().notice;
    expect(notice?.level).toBe('error');
    expect(notice?.text).toBe(NO_RECORD_MESSAGE);
    // 기록 없음 → 배너 숨김은 화면 경로와 같다
    expect(banner.hides).toBe(1);

    const human = await core.dispatch({ type: 'autosave.restore' });

    expect(human).toEqual({ ok: false, message: '복원할 자동 저장 기록이 없습니다.' });
    expect(calls).toEqual([`dialogs.message:error:${NO_RECORD_MESSAGE}`]);
    expect(banner.hides).toBe(2);
  });

  it('automationDispatch: 대화상자·파일 선택 창이 필요한 다섯 파일 액션은 창을 열지 않고 문서·알림을 바꾸지 않은 채 FILE_ACTION_NEEDS_DIALOG_MESSAGE로 끝난다. 같은 액션을 dispatch로 보내면 창을 연다', async () => {
    const storage = new MemoryStorage();
    const { core, calls } = makeAutomationHarness(storage);
    core.startAutosave();
    // 저장하지 않은 변경이 있어야 화면 경로의 새 문서·열기가 확인 대화상자를 연다
    penDot(core, 0, 0);
    const before = core.store.getState();
    const needsDialog: readonly FileAction[] = [
      { type: 'file.new' },
      { type: 'file.open' },
      { type: 'file.exportPng' },
      { type: 'file.exportSheet' },
      { type: 'palette.import' },
    ];

    for (const action of needsDialog) {
      expect(await core.automationDispatch(action), action.type).toEqual({ ok: false, message: FILE_ACTION_NEEDS_DIALOG_MESSAGE });
    }
    expect(calls).toEqual([]);
    const after = core.store.getState();
    expect(after.doc).toBe(before.doc);
    expect(after.revision).toBe(before.revision);
    expect(after.notice).toBe(before.notice);

    for (const action of needsDialog) await core.dispatch(action);
    expect(calls).toEqual([
      'dialogs.confirm:저장하지 않은 변경이 있습니다. 새 문서를 만들까요?',
      'dialogs.newDocument',
      'dialogs.confirm:저장하지 않은 변경이 있습니다. 다른 프로젝트를 열까요?',
      'files.pickText:.json,.pxe.json',
      'dialogs.exportPng',
      'dialogs.exportSheet',
      'files.pickText:.hex,.gpl',
    ]);
  });

  it('automationDispatch는 화면 디스패처와 같은 저장소를 쓰고 CoreAction 결과를 Promise로 감싸지 않는다', () => {
    const { core } = makeAutomationHarness(new MemoryStorage());
    expect(core.automationDispatch).not.toBe(core.dispatch);

    const r = core.automationDispatch({ type: 'tool.select', tool: 'fill' });

    expect(r).toEqual({ ok: true });
    expect(core.store.getState().tool).toBe('fill');
  });
});

describe('(개정 6) 복원 배너 상태(autosaveStatus)와 배너 중 작업 기록', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("기록이 있는 저장소에서 startAutosave() 뒤 autosaveStatus()가 {bannerVisible: true, savedAt: 기록의 savedAt}이고, automationDispatch({type: 'autosave.discard'}) 뒤 {bannerVisible: false, savedAt: null}이며 banner.hide가 불렸다", async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner, calls } = makeAutomationHarness(storage);
    expect(core.autosaveStatus()).toEqual({ bannerVisible: false, savedAt: null });

    core.startAutosave();

    expect(core.autosaveStatus()).toEqual({ bannerVisible: true, savedAt: '2026-10-14T03:00:00.000Z' });
    expect(banner.hides).toBe(0);

    const result = await core.automationDispatch({ type: 'autosave.discard' });

    expect(result).toEqual({ ok: true });
    expect(core.autosaveStatus()).toEqual({ bannerVisible: false, savedAt: null });
    expect(banner.hides).toBe(1);
    expect(banner.visible).toBe(false);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(core.isAutosaveRunning()).toBe(true);
    expect(calls).toEqual([]);
  });

  it('기록이 없는 저장소에서는 startAutosave() 뒤에도 autosaveStatus()가 {bannerVisible: false, savedAt: null}이고, 돌려준 값은 부를 때마다 새 사본이다', () => {
    const { core } = makeAutomationHarness(new MemoryStorage());
    core.startAutosave();

    const a = core.autosaveStatus();
    const b = core.autosaveStatus();

    expect(a).toEqual({ bannerVisible: false, savedAt: null });
    expect(a).not.toBe(b);
    expect(a).not.toBe(DEBUG_AUTOSAVE_NONE);
    expect(DEBUG_AUTOSAVE_NONE).toEqual({ bannerVisible: false, savedAt: null });
  });

  it("automationDispatch({type: 'autosave.restore'})로 기록을 복원하면 대화상자 없이 문서가 바뀌고 autosaveStatus()가 {bannerVisible: false, savedAt: null}이 된다. 저장소의 기록은 복원한 문서이므로 다시 쓰지 않는다", async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner, calls } = makeAutomationHarness(storage);
    core.startAutosave();
    // 배너 중 획은 복원으로 사라지므로 기록할 필요가 없다
    penDot(core, 0, 0);

    const result = await core.automationDispatch({ type: 'autosave.restore' });

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual([]);
    expect(core.autosaveStatus()).toEqual({ bannerVisible: false, savedAt: null });
    expect(banner.visible).toBe(false);
    const s = core.store.getState();
    expect(s.dirty).toBe(true);
    expect(toRows(firstCel(s.doc))).toEqual([
      '....',
      '.C..',
      '....',
      '....',
    ]);
    expect(storage.setCalls).toBe(0);
    expect(storedRecord(storage)?.revision).toBe(7);
  });

  it('깨진 기록: automationDispatch 복원은 대화상자 없이 오류 알림과 ok=false로 끝나고 배너·기록·autosaveStatus가 그대로다', async () => {
    const storage = new MemoryStorage();
    const broken = brokenRecord();
    storage.map.set(AUTOSAVE_KEY, broken);
    const { core, banner, calls } = makeAutomationHarness(storage);
    core.startAutosave();

    const result = await core.automationDispatch({ type: 'autosave.restore' });

    expect(result.ok).toBe(false);
    expect(result.message?.startsWith('자동 저장 기록을 열 수 없습니다')).toBe(true);
    expect(calls).toEqual([]);
    const notice = core.store.getState().notice;
    expect(notice?.level).toBe('error');
    expect(notice?.text).toBe(result.message);
    expect(banner.visible).toBe(true);
    expect(banner.hides).toBe(0);
    expect(core.autosaveStatus()).toEqual({ bannerVisible: true, savedAt: '2026-10-14T04:00:00.000Z' });
    expect(storage.getItem(AUTOSAVE_KEY)).toBe(broken);
    expect(core.isAutosaveRunning()).toBe(false);
  });

  it("배너가 떠 있는 동안 펜 획 2번(revision 2) → dispatch({type: 'autosave.discard'}) 직후 타이머를 돌리지 않아도 AUTOSAVE_KEY 기록의 revision이 지금 revision이다. 배너 중 아무것도 바꾸지 않고 discard하면 기록이 없다", async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner } = makeAutomationHarness(storage);
    core.startAutosave();
    penDot(core, 0, 0);
    penDot(core, 1, 0);
    expect(core.store.getState().revision).toBe(2);
    expect(storage.setCalls).toBe(0);

    const result = await banner.click({ type: 'autosave.discard' });

    expect(result).toEqual({ ok: true });
    // 타이머를 돌리지 않았다
    expect(storedRecord(storage)?.revision).toBe(2);
    expect(storedRecord(storage)?.revision).toBe(core.store.getState().revision);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      'KK..',
      '....',
      '....',
      '....',
    ]);
    expect(storage.setCalls).toBe(1);
    // 바로 쓴 뒤 같은 변경을 또 쓰지 않는다(페이지를 떠날 때의 flush 포함)
    vi.advanceTimersByTime(5000);
    core.flushAutosave();
    expect(storage.setCalls).toBe(1);

    const quiet = new MemoryStorage();
    quiet.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const idle = makeAutomationHarness(quiet);
    idle.core.startAutosave();

    expect(await idle.core.dispatch({ type: 'autosave.discard' })).toEqual({ ok: true });

    expect(quiet.getItem(AUTOSAVE_KEY)).toBeNull();
    vi.advanceTimersByTime(5000);
    idle.core.flushAutosave();
    expect(quiet.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(quiet.setCalls).toBe(0);
  });

  it('깨진 기록의 배너가 떠 있는 동안 자동화가 그린 작업도 automationDispatch 버리기 직후 기록된다(r6-autosave C 단계와 같은 흐름)', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, brokenRecord());
    const { core, calls } = makeAutomationHarness(storage);
    core.startAutosave();
    expect((await core.automationDispatch({ type: 'autosave.restore' })).ok).toBe(false);
    // 디버그 훅 stroke·drawPixelMap과 같은 경로(조립 코드의 toolContext)
    penDot(core, 3, 3);
    expect(core.autosaveStatus().bannerVisible).toBe(true);

    expect(await core.automationDispatch({ type: 'autosave.discard' })).toEqual({ ok: true });

    expect(core.autosaveStatus()).toEqual({ bannerVisible: false, savedAt: null });
    expect(storedRecord(storage)?.revision).toBe(core.store.getState().revision);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      '....',
      '....',
      '....',
      '...K',
    ]);
    expect(calls).toEqual([]);
  });

  it('배너를 닫을 때 사람이 획을 긋는 중이면 바로 쓰지 않고, 손을 뗀 뒤 커밋된 화소로 기록한다', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core } = makeAutomationHarness(storage);
    core.startAutosave();
    penDot(core, 0, 0);
    // 누른 채 끄는 중(트랜잭션 진행 중)
    core.tools.pen.down(core.toolContext, pointerAt(1, 1));
    core.tools.pen.move(core.toolContext, pointerAt(2, 1));
    expect(core.store.history.activeTransaction()).not.toBeNull();

    expect(await core.automationDispatch({ type: 'autosave.discard' })).toEqual({ ok: true });

    // 커밋하지 않은 화소가 기록에 들어가지 않게 미룬다
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    vi.advanceTimersByTime(3000);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();

    core.tools.pen.up(core.toolContext, pointerAt(2, 1));
    expect(core.store.getState().revision).toBe(2);
    vi.advanceTimersByTime(999);
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    vi.advanceTimersByTime(1);

    expect(storedRecord(storage)?.revision).toBe(2);
    expect(toRows(firstCel(storedDoc(storage)))).toEqual([
      'K...',
      '.KK.',
      '....',
      '....',
    ]);
    expect(storage.setCalls).toBe(1);
  });

  it('배너 상태는 화면 디스패처([복원]·[버리기] 버튼)로 닫아도 함께 바뀐다', async () => {
    const storage = new MemoryStorage();
    storage.map.set(AUTOSAVE_KEY, previousSessionRecord());
    const { core, banner } = makeAutomationHarness(storage);
    core.startAutosave();
    expect(core.autosaveStatus().savedAt).toBe(PREVIOUS_SAVED_AT);

    await banner.click({ type: 'autosave.restore' });

    expect(core.autosaveStatus()).toEqual({ bannerVisible: false, savedAt: null });
  });
});

// ─────────────────────────────────────────────────────────────
// 조립 도우미
// ─────────────────────────────────────────────────────────────

function metrics(deviceWidth: number, deviceHeight: number): CanvasMetrics {
  return { left: 0, top: 0, cssWidth: deviceWidth, cssHeight: deviceHeight, deviceWidth, deviceHeight };
}

function stateWith(patch: Partial<EditorState>): EditorState {
  const base = storeApi.initialState(documentApi.create({ width: 8, height: 8 }));
  return { ...base, ...patch };
}

describe('조립 도우미', () => {
  it('(브라우저) 창 크기를 바꾼 뒤에도 zoom이 정수다: 화면 맞춤 패치는 ZOOM_LEVELS의 정수 값과 pan 0이다', () => {
    const d32 = documentApi.create({ width: 32, height: 32 });
    // 32×16=512 ≤ 540(600×0.9), 32×24=768 > 540
    expect(fitViewPatch(d32, metrics(800, 600))).toEqual({ zoom: 16, panX: 0, panY: 0 });
    const d64 = documentApi.create({ width: 64, height: 64 });
    expect(fitViewPatch(d64, metrics(800, 600))).toEqual({ zoom: 8, panX: 0, panY: 0 });
    // 창을 줄인 경우: 32×4=128 ≤ 135(150×0.9), 32×6=192 > 135
    expect(fitViewPatch(d32, metrics(300, 150))).toEqual({ zoom: 4, panX: 0, panY: 0 });
    const d1 = documentApi.create({ width: 1, height: 1 });
    expect(fitViewPatch(d1, metrics(800, 600))).toEqual({ zoom: 64, panX: 0, panY: 0 });
  });

  it('캔버스가 아직 배치되지 않아 장치 크기가 0이면 화면 맞춤을 미룬다(null)', () => {
    const d32 = documentApi.create({ width: 32, height: 32 });
    expect(fitViewPatch(d32, metrics(0, 0))).toBeNull();
    expect(fitViewPatch(d32, metrics(800, 0))).toBeNull();
  });

  it('문서 교체(replace) 알림에만 화면 맞춤을 다시 한다', () => {
    const replace: StoreChange = { keys: new Set(['doc', 'revision', 'dirty']), doc: { kinds: ['replace'] }, live: false };
    const pixels: StoreChange = { keys: new Set(['doc', 'revision', 'dirty']), doc: { kinds: ['pixels'] }, live: false };
    const view: StoreChange = { keys: new Set(['view']), doc: null, live: false };
    expect(needsFit(replace)).toBe(true);
    expect(needsFit(pixels)).toBe(false);
    expect(needsFit(view)).toBe(false);
  });

  it('커서 미리보기: hover가 없으면 빈 목록, 있으면 현재 도구의 footprint(브러시 크기 반영)', () => {
    const tools = toolRegistryApi.create();
    expect(overlayFor(stateWith({ hover: null }), tools).footprint).toEqual([]);
    expect(overlayFor(stateWith({ hover: { x: 3, y: 4 } }), tools).footprint).toEqual([{ x: 3, y: 4 }]);

    const big = stateWith({ hover: { x: 3, y: 4 }, toolOptions: { ...DEFAULT_TOOL_OPTIONS, brushSize: 2 } });
    const keys = overlayFor(big, tools)
      .footprint.map((p) => `${p.x},${p.y}`)
      .sort();
    expect(keys).toEqual(['3,4', '3,5', '4,4', '4,5']);
  });

  it('복원 배너 문구: 저장 시각을 지역 시각 YYYY-MM-DD HH:mm으로 넣고, 읽을 수 없는 시각은 그대로 넣는다', () => {
    const local = new Date(2026, 9, 14, 9, 5, 30);
    expect(formatSavedAt(local.toISOString())).toBe('2026-10-14 09:05');
    expect(formatSavedAt('어제쯤')).toBe('어제쯤');
    const text = restoreBannerText({ savedAt: local.toISOString(), revision: 3, project: '{}' });
    expect(text).toBe('저장하지 않은 이전 작업이 있습니다(2026-10-14 09:05). 복원하거나 버리기 전에는 자동 저장하지 않습니다.');
    expect(RESTORE_BANNER_NOTE).toBe('복원하거나 버리기 전에는 자동 저장하지 않습니다.');
  });
});

// ─────────────────────────────────────────────────────────────
// 진입 HTML과 배포 빌드
// ─────────────────────────────────────────────────────────────

describe('index.html과 배포 빌드', () => {
  it('index.html은 lang ko, 제목 \'픽셀 에디터\', #app, src/main.ts 모듈 스크립트를 가진다', () => {
    const html = readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('<html lang="ko">');
    expect(html).toContain('<title>픽셀 에디터</title>');
    expect(html).toContain('<div id="app"></div>');
    expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
  });

  it('npm run build가 성공하고 dist/assets의 JS 파일에 \'__pxe\' 문자열이 없다', () => {
    // dist를 쓰는 다른 작업과 겹치지 않도록 같은 빌드를 _workspace/tmp 아래에 낸다(npm run build = vite build)
    const outDir = path.join(PROJECT_ROOT, '_workspace', 'tmp', 'app-main-build-test');
    const run = spawnSync('npx', ['--no-install', 'vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      // Vitest가 NODE_ENV=test로 두면 Vite가 개발 모드 값(import.meta.env.DEV=true)으로 빌드하므로 배포 빌드와 같게 맞춘다
      env: { ...process.env, NODE_ENV: 'production' },
      maxBuffer: 16 * 1024 * 1024,
    });
    try {
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      const assets = path.join(outDir, 'assets');
      expect(existsSync(assets)).toBe(true);
      const jsFiles = readdirSync(assets).filter((f) => f.endsWith('.js'));
      expect(jsFiles.length).toBeGreaterThan(0);
      const sources = jsFiles.map((f) => readFileSync(path.join(assets, f), 'utf8'));
      for (const [i, code] of sources.entries()) {
        expect(code.includes('__pxe'), jsFiles[i]).toBe(false);
      }
      // 빈 번들이 아니라 조립 코드가 실제로 들어갔는지 확인한다(배너 문구는 main.ts에만 있다)
      expect(sources.some((code) => code.includes('복원하거나 버리기 전에는 자동 저장하지 않습니다'))).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('src/main.ts에서 debugApi.install 인자에 automationDispatch와 autosave가, bridgeClientApi.start 인자에 isBusy가 있다(파일 검색)', () => {
    const src = readFileSync(path.join(PROJECT_ROOT, 'src', 'main.ts'), 'utf8');

    const install = /debugApi\.install\(\s*\{([^}]*)\}/.exec(src);
    expect(install).not.toBeNull();
    const installArgs = install?.[1] ?? '';
    expect(installArgs).toMatch(/\bdispatch:\s*core\.automationDispatch\b/);
    expect(installArgs).toMatch(/\bautosave:\s*\(\)\s*=>\s*core\.autosaveStatus\(\)/);
    // 화면 디스패처를 단축 속성(`dispatch,`)으로 넘기지 않는다
    expect(installArgs).not.toMatch(/(^|[\s,{])dispatch\s*,/);

    const start = /bridgeClientApi\.start\(\s*\{([^}]*)\}/.exec(src);
    expect(start).not.toBeNull();
    const startArgs = start?.[1] ?? '';
    expect(startArgs).toMatch(/\bisBusy:\s*\(\)\s*=>\s*canvasInput\.isBusy\(\)/);
    // 대화상자 열림은 브리지 대기 조건에 넣지 않는다(D60)
    expect(startArgs).not.toContain('dialogs.isOpen');

    // 단축키의 isBusy 조건은 그대로 대화상자 열림도 본다
    expect(src).toMatch(/keymapApi\.attach\([^;]*canvasInput\.isBusy\(\)\s*\|\|\s*dialogs\.isOpen\(\)/);
  });

  it("npm run build가 통과하고 dist의 JS에 '__pxe_mcp'·'pxe-mcp-status' 문자열이 없다", () => {
    // 위 테스트와 같은 배포 빌드를 다른 폴더에 낸다(main.ts가 debug/types의 DEBUG_AUTOSAVE_NONE을 가져와도 브리지 문자열이 딸려 오지 않는지)
    const outDir = path.join(PROJECT_ROOT, '_workspace', 'tmp', 'app-main-automation-build-test');
    const run = spawnSync('npx', ['--no-install', 'vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
      maxBuffer: 16 * 1024 * 1024,
    });
    try {
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      const assets = path.join(outDir, 'assets');
      const jsFiles = readdirSync(assets).filter((f) => f.endsWith('.js'));
      expect(jsFiles.length).toBeGreaterThan(0);
      for (const f of jsFiles) {
        const code = readFileSync(path.join(assets, f), 'utf8');
        expect(code.includes('__pxe_mcp'), f).toBe(false);
        expect(code.includes('pxe-mcp-status'), f).toBe(false);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
