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
  /**
   * (개정 6) 대기 중인 저장이 없어도 지금 문서를 바로 기록한다(대기 타이머가 있으면 지우고 쓴다).
   * 히스토리 트랜잭션(획)이 진행 중이면 쓰지 않고 delayMs 뒤 다시 시도한다(start의 규칙과 같다). 쓰기 실패는 start와 같이 onWarn 한 번.
   * 조립 코드는 복원 배너가 닫힐 때(hideBanner) 문서가 dirty면 부른다. 배너가 떠 있는 동안 한 작업은 revision 변화가 이미 지나가
   * 다음 변경 전까지 기록되지 않기 때문이다. stop() 뒤에는 아무것도 하지 않는다
   */
  saveNow(): void;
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
  /**
   * (개정 6) 기본 true(화면 버튼·메뉴·단축키 경로). false면 자동화(디버그 훅·MCP) 경로다. 사람의 응답을 기다리는 창을 열지 않는다:
   * - dialogs의 어떤 함수도 부르지 않고 files.pickText도 부르지 않는다.
   * - 대화상자·파일 선택 창이 필요한 file.new, file.open, file.exportPng, file.exportSheet, palette.import는 아무것도 바꾸지 않고
   *   ok=false, message FILE_ACTION_NEEDS_DIALOG_MESSAGE를 돌려준다.
   * - 그 밖의 액션(file.save, palette.export, autosave.restore, autosave.discard)은 interactive true와 같게 동작하되,
   *   오류 대화상자를 띄우던 자리(기록 없음, 기록이 깨짐, 문서 교체 실패 등)에서는 같은 문구로 notice.show(level 'error')만 하고 ok=false다.
   *   상태 변화(배너 숨김 여부, 기록 지우기)는 interactive true와 같다
   */
  readonly interactive?: boolean;
}

/** (개정 6) FileActionDeps.interactive가 false일 때 대화상자·파일 선택 창이 필요한 파일 액션에 돌려주는 문구 */
export const FILE_ACTION_NEEDS_DIALOG_MESSAGE =
  '대화상자나 파일 선택 창이 필요한 파일 액션이라 자동화 경로에서는 실행하지 않습니다. 디버그 훅의 전용 함수(saveProject·loadProject·exportPng·exportSheet·loadPalette)를 쓰세요.';

export type FileActionHandler = (action: FileAction) => Promise<ActionResult>;

/** src/app/file-actions.ts */
export interface FileActionsApi {
  create(deps: FileActionDeps): FileActionHandler;
}

/** src/app/dispatcher.ts */
export interface DispatcherApi {
  /**
   * FILE_ACTION_TYPES에 있는 type은 files로, 나머지는 actionsApi.apply(store, action)로 보낸다.
   * CoreAction의 결과는 Promise로 감싸지 않고 동기로 돌려준다(디버그 훅 loadPalette·loadProject가 결과를 바로 읽는다.
   * 개정 6에서 주석으로 고정했다. 파일 액션 결과만 Promise다)
   */
  create(store: EditorStore, files: FileActionHandler): Dispatch;
}
