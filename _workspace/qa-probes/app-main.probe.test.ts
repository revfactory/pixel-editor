// QA 확인용(app-main 1회차). createAppCore의 자동 저장 경계 두 가지를 재현한다. 소스는 고치지 않는다.
// 1) [복원] 뒤 기록의 revision만 비교하면, 옛 기록 revision과 새 세션 revision이 같아 새로 쓴 기록을 못 알아볼 수 있다.
// 2) 배너가 떠 있는 동안 그린 작업은 [버리기] 뒤 다음 변경이 있기 전까지 기록되지 않는다(페이지를 떠나며 flush해도 쓰지 않는다).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_KEY } from '../../src/app/types';
import type { AutosaveRecord, BrowserFiles, StorageLike } from '../../src/app/types';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import type { RGBA } from '../../src/core/types';
import { projectApi } from '../../src/io/project';
import { createAppCore } from '../../src/main';
import type { AppCore, RestoreBanner } from '../../src/main';
import type { PointerInput } from '../../src/tools/types';
import type { DialogApi, Dispatch } from '../../src/ui/types';

const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 };

class Mem implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

class Banner implements RestoreBanner {
  dispatch: Dispatch | null = null;
  show(_t: string, d: Dispatch): void {
    this.dispatch = d;
  }
  hide(): void {}
}

const dialogs: DialogApi = {
  isOpen: () => false,
  confirm: async () => true,
  message: async () => undefined,
  newDocument: async () => null,
  exportPng: async () => null,
  exportSheet: async () => null,
};
const files: BrowserFiles = { download: () => undefined, pickText: async () => null };

function record(revision: number): string {
  const doc = documentApi.create({ width: 4, height: 4, name: 'old' });
  bufferApi.set(documentApi.celAt(doc, 0, 0), 1, 1, CYAN);
  const r: AutosaveRecord = { savedAt: '2026-10-14T03:00:00.000Z', revision, project: projectApi.serialize(doc) };
  return JSON.stringify(r);
}

function dot(core: AppCore, x: number, y: number): void {
  const p: PointerInput = { x, y, button: 0, shift: false, ctrl: false, alt: false };
  core.tools.pen.down(core.toolContext, p);
  core.tools.pen.up(core.toolContext, p);
}

describe('app-main 자동 저장 경계 확인', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('옛 기록 revision 2 → [복원] → 획 하나: 기록은 새로 써졌지만 revision 값은 2 그대로다', async () => {
    const storage = new Mem();
    storage.map.set(AUTOSAVE_KEY, record(2));
    const banner = new Banner();
    const core = createAppCore({ doc: documentApi.create({ width: 8, height: 8 }), storage, dialogs, files, banner });
    core.startAutosave();
    await banner.dispatch!({ type: 'autosave.restore' });
    dot(core, 3, 3);
    vi.advanceTimersByTime(1000);
    const now = JSON.parse(storage.getItem(AUTOSAVE_KEY)!) as AutosaveRecord;
    expect(now.savedAt).not.toBe('2026-10-14T03:00:00.000Z'); // 새로 썼다
    expect(now.revision).toBe(2); // 그러나 revision만 보면 바뀌지 않은 것으로 보인다
  });

  it('배너 중 획 두 개 → [버리기] → 추가 변경 없이 flush: 기록이 없다(배너 중 작업이 저장되지 않음)', async () => {
    const storage = new Mem();
    storage.map.set(AUTOSAVE_KEY, record(5));
    const banner = new Banner();
    const core = createAppCore({ doc: documentApi.create({ width: 8, height: 8 }), storage, dialogs, files, banner });
    core.startAutosave();
    dot(core, 0, 0);
    dot(core, 1, 0);
    await banner.dispatch!({ type: 'autosave.discard' });
    expect(core.isAutosaveRunning()).toBe(true);
    expect(core.store.getState().revision).toBe(2);
    vi.advanceTimersByTime(5000);
    core.flushAutosave(); // pagehide에서 부르는 것과 같다
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
  });
});
