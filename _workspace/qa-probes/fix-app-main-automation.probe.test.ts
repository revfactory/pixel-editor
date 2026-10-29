// QA 확인용(fix-app-main-automation 1회차). 소스는 고치지 않는다.
// 1) hideBanner의 saveNow 조건(startedNow && dirty && 기록 없음)이 명세 문구('dirty면 saveNow')보다 좁아 생기는 경로를 확인한다:
//    [복원] 성공 뒤 훅으로 autosave.discard를 직접 보내면, 복원한 dirty 문서가 다음 변경 전까지 기록되지 않는다.
// 2) 같은 문서에서 [버리기]만 고른 경로(배너 중 작업)는 바로 기록된다(수용 기준 4의 반대쪽 확인).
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
  sets = 0;
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.sets++;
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

const calls: string[] = [];
const dialogs: DialogApi = {
  isOpen: () => {
    calls.push('isOpen');
    return false;
  },
  confirm: async () => {
    calls.push('confirm');
    return true;
  },
  message: async () => {
    calls.push('message');
  },
  newDocument: async () => null,
  exportPng: async () => null,
  exportSheet: async () => null,
};
const files: BrowserFiles = { download: () => undefined, pickText: async () => null };

function record(): string {
  const doc = documentApi.create({ width: 4, height: 4, name: 'old' });
  bufferApi.set(documentApi.celAt(doc, 0, 0), 1, 1, CYAN);
  const r: AutosaveRecord = { savedAt: '2026-10-14T03:00:00.000Z', revision: 5, project: projectApi.serialize(doc) };
  return JSON.stringify(r);
}

function dot(core: AppCore, x: number, y: number): void {
  const p: PointerInput = { x, y, button: 0, shift: false, ctrl: false, alt: false };
  core.tools.pen.down(core.toolContext, p);
  core.tools.pen.up(core.toolContext, p);
}

describe('fix-app-main-automation hideBanner 조건 확인', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('[복원] 성공 뒤 automationDispatch로 autosave.discard를 보내면 기록이 지워지고, dirty인 복원 문서는 flush해도 기록되지 않는다(알려진 빈틈)', async () => {
    const storage = new Mem();
    storage.map.set(AUTOSAVE_KEY, record());
    const banner = new Banner();
    const core = createAppCore({ doc: documentApi.create({ width: 8, height: 8 }), storage, dialogs, files, banner });
    core.startAutosave();
    expect((await banner.dispatch!({ type: 'autosave.restore' })).ok).toBe(true);
    expect(core.store.getState().dirty).toBe(true);
    expect(core.autosaveStatus().bannerVisible).toBe(false);

    expect(await core.automationDispatch({ type: 'autosave.discard' })).toEqual({ ok: true });

    vi.advanceTimersByTime(5000);
    core.flushAutosave();
    expect(core.store.getState().dirty).toBe(true);
    // 명세 문구('dirty면 saveNow')대로라면 여기서 기록이 있어야 한다
    expect(storage.getItem(AUTOSAVE_KEY)).toBeNull();
    expect(storage.sets).toBe(0);
  });

  it('배너 중 획 하나 → automationDispatch discard: 대화상자 없이 바로 기록된다', async () => {
    calls.length = 0;
    const storage = new Mem();
    storage.map.set(AUTOSAVE_KEY, record());
    const banner = new Banner();
    const core = createAppCore({ doc: documentApi.create({ width: 8, height: 8 }), storage, dialogs, files, banner });
    core.startAutosave();
    dot(core, 2, 2);
    expect(await core.automationDispatch({ type: 'autosave.discard' })).toEqual({ ok: true });
    const r = JSON.parse(storage.getItem(AUTOSAVE_KEY)!) as AutosaveRecord;
    expect(r.revision).toBe(1);
    expect(storage.sets).toBe(1);
    expect(calls).toEqual([]);
  });
});
