// app 계약 파일: 파일 액션, 브라우저 파일 입출력, 자동 저장, 디스패처.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
//
// 내보내기 규칙:
//   src/app/file-actions.ts  → export const fileActionsApi: FileActionsApi
//   src/app/browser-files.ts → export const browserFilesApi: BrowserFilesApi
//   src/app/autosave.ts      → export const autosaveApi: AutosaveApi   (DOM 사용 금지, StorageLike만 쓴다)
//   src/app/dispatcher.ts    → export const dispatcherApi: DispatcherApi
import type { ActionResult, CoreAction, EditorStore, FileAction, NoticeLevel } from '../core/types';
import type { ExportedFile } from '../io/types';
import type { DialogApi, Dispatch } from '../ui/types';

export interface PickedFile {
  readonly name: string;
  readonly text: string;
}

/** 브라우저 파일 입출력. Node 테스트에서는 가짜 구현을 넣는다 */
export interface BrowserFiles {
  /** Blob + object URL + <a download>로 내려받는다 */
  download(file: ExportedFile): void;
  /** 숨긴 <input type="file">로 텍스트 파일 하나를 고른다. 취소하면 null */
  pickText(accept: string): Promise<PickedFile | null>;
}

/** src/app/browser-files.ts */
export interface BrowserFilesApi {
  create(): BrowserFiles;
}

/** localStorage와 같은 형태(Node 테스트에서 Map으로 가짜를 만든다) */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const AUTOSAVE_KEY = 'pxe.autosave.v1';
export const AUTOSAVE_DELAY_MS = 1000;

export interface AutosaveRecord {
  /** ISO 8601 시각 */
  readonly savedAt: string;
  readonly revision: number;
  /** projectApi.serialize 결과 */
  readonly project: string;
}

export interface AutosaveHandle {
  /** 대기 중인 저장을 바로 실행한다 */
  flush(): void;
  stop(): void;
}

/** src/app/autosave.ts */
export interface AutosaveApi {
  /**
   * 문서가 바뀌면(revision 증가, live 알림 제외) delayMs 뒤에 AUTOSAVE_KEY에 AutosaveRecord를 쓴다. 연속 변경은 마지막 것만 쓴다.
   * 쓸 시점에 히스토리 트랜잭션(획)이 진행 중이면 쓰지 않고 delayMs 뒤에 다시 시도한다(커밋하지 않은 화소가 기록에 들어가지 않게).
   * markDirty 알림(keys {'dirty'})처럼 revision이 오르지 않은 알림에는 쓰지 않는다. start는 기록을 바로 쓰지 않는다.
   * storage.setItem이 예외를 던지면 삼키고 onWarn을 한 번만 부른다.
   * 조립 코드는 이전 기록이 있으면 복원 배너의 [복원]·[버리기]가 끝난 뒤(hideBanner 시점)에 start를 부른다.
   * 배너가 떠 있는 동안 자동 저장하면 옛 기록이 현재 문서로 덮이기 때문이다
   */
  start(store: EditorStore, storage: StorageLike, onWarn: (text: string, level: NoticeLevel) => void, delayMs?: number): AutosaveHandle;
  /** 없거나 JSON이 잘못되었으면 null */
  read(storage: StorageLike): AutosaveRecord | null;
  clear(storage: StorageLike): void;
}

export interface FileActionDeps {
  readonly store: EditorStore;
  readonly dispatchCore: (action: CoreAction) => ActionResult;
  readonly dialogs: DialogApi;
  readonly files: BrowserFiles;
  readonly storage: StorageLike;
  /**
   * 자동 저장 복원 배너를 숨긴다(복원·버리기 후). 조립 코드(main.ts)는 이 함수 안에서 배너를 숨기고
   * 자동 저장이 아직 시작되지 않았으면 autosaveApi.start를 부른다(여러 번 불려도 한 번만 시작)
   */
  readonly hideBanner: () => void;
}

export type FileActionHandler = (action: FileAction) => Promise<ActionResult>;

/** src/app/file-actions.ts */
export interface FileActionsApi {
  create(deps: FileActionDeps): FileActionHandler;
}

/** src/app/dispatcher.ts */
export interface DispatcherApi {
  /** FILE_ACTION_TYPES에 있는 type은 files로, 나머지는 actionsApi.apply(store, action)로 보낸다 */
  create(store: EditorStore, files: FileActionHandler): Dispatch;
}
