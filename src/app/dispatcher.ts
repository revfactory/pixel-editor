// 디스패처: 모든 액션의 입구. 파일·대화상자가 필요한 FileAction은 파일 처리기로, 나머지 CoreAction은 actionsApi로 보낸다.
// 버튼·단축키·캔버스 입력·디버그 훅이 이 함수 하나만 알면 되도록 나눈다(경계 B12).
import { actionsApi } from '../core/actions';
import { FILE_ACTION_TYPES } from '../core/types';
import type { Action, ActionResult, EditorStore, FileAction } from '../core/types';
import type { Dispatch } from '../ui/types';
import type { DispatcherApi, FileActionHandler } from './types';

function isFileAction(action: Action): action is FileAction {
  return FILE_ACTION_TYPES.some((t) => t === action.type);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function failure(err: unknown): ActionResult {
  return { ok: false, message: `작업을 처리하지 못했습니다: ${errorText(err)}` };
}

function create(store: EditorStore, files: FileActionHandler): Dispatch {
  return (action) => {
    // 디버그 훅·자동화는 타입 밖 값(null, type 없는 객체)도 넘길 수 있다. 호출부(버튼 처리기 등)가 예외를 받지 않게
    // 동기 예외와 Promise 거부를 모두 ok=false 결과로 바꾼다
    try {
      if (isFileAction(action)) return files(action).catch(failure);
      return actionsApi.apply(store, action);
    } catch (err) {
      return failure(err);
    }
  };
}

export const dispatcherApi: DispatcherApi = { create };
