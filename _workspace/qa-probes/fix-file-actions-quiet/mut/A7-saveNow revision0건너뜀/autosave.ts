// 자동 저장(app-file-actions). 문서가 바뀌면 잠시 뒤 StorageLike(브라우저에서는 localStorage)에 프로젝트 문자열을 쓴다.
// DOM을 쓰지 않는다. Node 테스트에서 Map으로 만든 가짜 저장소와 가짜 타이머로 검사한다.
import type { EditorStore, NoticeLevel, StoreChange } from '../../../../../src/core/types';
import { projectApi } from '../../../../../src/io/project';
import { AUTOSAVE_DELAY_MS, AUTOSAVE_KEY } from '../../../../../src/app/types';
import type { AutosaveApi, AutosaveHandle, AutosaveRecord, StorageLike } from '../../../../../src/app/types';

const WRITE_FAILED_TEXT =
  '자동 저장에 실패했습니다. 브라우저 저장소가 가득 찼거나 쓸 수 없습니다. 작업을 잃지 않으려면 프로젝트를 파일로 저장하세요.';

/** 히스토리 기록이나 문서 교체로 revision이 올라간 알림만 저장 대상이다. 획 진행 중 알림(live)은 revision이 그대로다 */
function isDocumentChange(change: StoreChange): boolean {
  return !change.live && change.keys.has('revision');
}

function start(
  store: EditorStore,
  storage: StorageLike,
  onWarn: (text: string, level: NoticeLevel) => void,
  delayMs: number = AUTOSAVE_DELAY_MS,
): AutosaveHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let warned = false;
  let stopped = false;

  function warnOnce(): void {
    // 저장소가 가득 찬 상태는 바뀌지 않으므로 변경마다 경고하면 알림이 쌓이기만 한다
    if (warned) return;
    warned = true;
    try {
      onWarn(WRITE_FAILED_TEXT, 'warn');
    } catch {
      // 경고 표시가 실패해도 편집은 계속되어야 한다
    }
  }

  /** 획(트랜잭션) 진행 중이면 셀에 아직 커밋하지 않은 화소가 들어 있다 */
  function inTransaction(): boolean {
    return store.history.activeTransaction() !== null;
  }

  function schedule(): void {
    cancelTimer();
    timer = setTimeout(onTimer, delayMs);
  }

  function onTimer(): void {
    timer = null;
    // 획 도중에 쓰면 커밋하지 않은 화소가 기록에 들어가고, 그 획을 취소하면 revision이 그대로라 다시 쓰지 않는다.
    // 그래서 획이 끝날 때까지 미룬다. 커밋되면 구독이 타이머를 다시 걸고, 취소되면 다음 시도에서 커밋된 상태를 쓴다
    if (inTransaction()) {
      schedule();
      return;
    }
    write();
  }

  function write(): void {
    // 타이머 콜백에서 던진 예외는 아무도 받지 못하므로 직렬화 오류까지 여기서 모두 삼킨다
    try {
      const state = store.getState();
      const record: AutosaveRecord = {
        savedAt: new Date().toISOString(),
        revision: state.revision,
        project: projectApi.serialize(state.doc),
      };
      storage.setItem(AUTOSAVE_KEY, JSON.stringify(record));
    } catch {
      warnOnce();
    }
  }

  function cancelTimer(): void {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  }

  const unsubscribe = store.subscribe((change) => {
    if (stopped || !isDocumentChange(change)) return;
    // 연속 변경은 마지막 것만 쓴다. 획마다 문서 전체를 직렬화하지 않도록 타이머를 다시 건다
    schedule();
  });

  return {
    flush(): void {
      if (stopped || timer === null) return;
      cancelTimer();
      // flush는 페이지를 떠나기 직전처럼 기다릴 수 없을 때 부른다. 커밋한 변경을 잃지 않도록 획 도중이어도 지금 쓴다
      write();
      // 획 도중에 썼다면 그 획이 취소될 수 있으므로 획이 끝난 뒤 커밋된 상태로 한 번 더 쓴다
      if (inTransaction()) schedule();
    },
    saveNow(): void {
      if (stopped) return;
      // 대기 중인 저장은 지금 쓰는 기록에 포함되므로 다시 쓰지 않게 지운다
      cancelTimer();
      // flush와 달리 기다릴 수 있는 시점(배너를 닫을 때)에 부르므로 커밋하지 않은 화소를 쓰지 않는다.
      // 획이 끝난 뒤 다시 시도할 때 그 시점 문서를 쓴다
      if (inTransaction()) {
        schedule();
        return;
      }
      if (store.getState().revision === 0) return;
      // 배너가 떠 있는 동안 지나간 변경은 revision 비교로 알 수 없으므로 비교 없이 쓴다
      write();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      cancelTimer();
      unsubscribe();
    },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function read(storage: StorageLike): AutosaveRecord | null {
  let text: string | null;
  try {
    text = storage.getItem(AUTOSAVE_KEY);
  } catch {
    // 사이트 데이터 차단 상태에서는 localStorage 접근 자체가 예외를 던진다. 복원할 기록이 없는 것으로 본다
    return null;
  }
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { savedAt, revision, project } = raw;
  if (typeof savedAt !== 'string' || typeof project !== 'string') return null;
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return null;
  return { savedAt, revision, project };
}

function clear(storage: StorageLike): void {
  storage.removeItem(AUTOSAVE_KEY);
}

export const autosaveApi: AutosaveApi = { start, read, clear };
