// 단축키 표 판정과 window keydown 연결.
// 키 판정은 KeyboardEvent.code와 수정 키만 쓴다. key는 한글 입력 상태에서 'ㅠ' 같은 자모가,
// macOS Option 조합에서 '˜' 같은 문자가 되어 표와 맞지 않기 때문이다(아키텍처 D6).
// 모듈 최상위에서 window·document에 접근하지 않는다(Node 테스트에서 import하기 위해서다).
import type { Action, ActionType } from '../core/types';
import type { Dispatch, KeyBinding, KeyEventLike, KeymapApi, TargetLike } from './types';

/** isTextInputTarget에서 키 입력을 받지 않는 INPUT type(계약 주석의 목록) */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'color', 'file']);

/**
 * 키를 누르고 있을 때 반복 입력으로 다시 실행하는 액션.
 * 그 밖의 액션(새 레이어, 프레임 복제, 저장, 재생 전환 등)은 키를 오래 누르면 수십 번 실행되므로 첫 입력만 처리한다
 */
const REPEATABLE_ACTIONS: ReadonlySet<ActionType> = new Set<ActionType>([
  'frame.prev',
  'frame.next',
  'view.zoomIn',
  'view.zoomOut',
  'edit.undo',
  'edit.redo',
]);

/** 수정 키 하나를 표 값(생략 = 누르지 않음)과 비교한다 */
function sameModifier(binding: boolean | undefined, pressed: boolean): boolean {
  return (binding ?? false) === pressed;
}

// 이벤트에서 code·ctrlKey·metaKey·shiftKey·altKey만 읽는다
function match(e: KeyEventLike, keymap: readonly KeyBinding[]): KeyBinding | null {
  const code = e.code;
  const ctrl = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;
  const alt = e.altKey;
  for (const b of keymap) {
    if (b.code !== code) continue;
    if (!sameModifier(b.ctrl, ctrl)) continue;
    if (!sameModifier(b.shift, shift)) continue;
    if (!sameModifier(b.alt, alt)) continue;
    return b;
  }
  return null;
}

function isTextInputTarget(target: TargetLike | null): boolean {
  if (target === null) return false;
  if (target.isContentEditable === true) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  // type 속성이 없거나 알 수 없는 값이면 브라우저가 text로 다룬다
  const type = (target.type ?? '').toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(type);
}

/** 사람이 읽는 조합 이름. 예: 'Ctrl+Shift+KeyZ' */
function comboText(b: KeyBinding): string {
  const parts: string[] = [];
  if (b.ctrl === true) parts.push('Ctrl');
  if (b.shift === true) parts.push('Shift');
  if (b.alt === true) parts.push('Alt');
  parts.push(b.code);
  return parts.join('+');
}

function findConflicts(keymap: readonly KeyBinding[]): string[] {
  const groups = new Map<string, KeyBinding[]>();
  for (const b of keymap) {
    const combo = comboText(b);
    const list = groups.get(combo);
    if (list === undefined) groups.set(combo, [b]);
    else list.push(b);
  }
  const out: string[] = [];
  for (const [combo, list] of groups) {
    if (list.length < 2) continue;
    // 뒤에 있는 항목은 match가 첫 항목만 돌려주므로 영영 실행되지 않는다
    out.push(`${combo}: ${list.map((b) => `${b.label}(${b.action.type})`).join(', ')}`);
  }
  return out;
}

/** keydown 처리에 쓰는 이벤트 값. KeyboardEvent가 이 형태를 만족한다(Node 테스트에서 가짜 객체로 만들 수 있게) */
export interface KeyDownEventLike extends KeyEventLike {
  /** KeyboardEvent.target. 입력 요소 판정에만 쓴다 */
  readonly target: unknown;
  readonly repeat: boolean;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

/** 이벤트 대상에서 입력 요소 판정에 쓰는 값만 읽는다. Element가 아닌 대상(window 등)은 null */
export function toTargetLike(t: unknown): TargetLike | null {
  if (typeof t !== 'object' || t === null) return null;
  const tagName = 'tagName' in t && typeof t.tagName === 'string' ? t.tagName : undefined;
  const type = 'type' in t && typeof t.type === 'string' ? t.type : undefined;
  const isContentEditable = 'isContentEditable' in t && t.isContentEditable === true;
  return { tagName, type, isContentEditable };
}

/** dispatch 결과가 Promise면 실패를 콘솔에 남긴다. 단축키 처리기가 처리되지 않은 거부를 남기지 않게 한다 */
function runDispatch(dispatch: Dispatch, action: Action): void {
  const result = dispatch(action);
  if (result instanceof Promise) {
    result.catch((err: unknown) => {
      console.error(`단축키 액션 ${action.type} 실행 중 오류`, err);
    });
  }
}

/**
 * attach가 window에 붙이는 keydown 처리 함수. Node 테스트가 가짜 이벤트로 직접 부를 수 있게 따로 내보낸다.
 * 거르는 순서: 이미 처리된 이벤트(defaultPrevented, 예: 캔버스 입력의 Esc 획 취소) → 입력 요소 대상 → isBusy → 표 판정.
 */
export function createKeydownHandler(
  dispatch: Dispatch,
  keymap: readonly KeyBinding[],
  isBusy: () => boolean,
): (e: KeyDownEventLike) => void {
  return (e) => {
    if (e.defaultPrevented) return;
    if (isTextInputTarget(toTargetLike(e.target))) return;
    if (isBusy()) return;
    const binding = match(e, keymap);
    if (binding === null) return;
    // 브라우저 기본 동작(Ctrl+S 저장 창, 화살표 스크롤, Enter로 버튼 누름)을 막는다. 반복 입력도 막아야 기본 동작이 새지 않는다
    e.preventDefault();
    if (e.repeat && !REPEATABLE_ACTIONS.has(binding.action.type)) return;
    runDispatch(dispatch, binding.action);
  };
}

function attach(target: Window, dispatch: Dispatch, keymap: readonly KeyBinding[], isBusy: () => boolean): () => void {
  const handler = createKeydownHandler(dispatch, keymap, isBusy);
  // 버블 단계에 붙인다. 캔버스 입력(캡처 단계)과 대화상자가 먼저 처리하고 preventDefault·stopPropagation할 수 있게 한다
  const onKeyDown = (e: KeyboardEvent): void => handler(e);
  target.addEventListener('keydown', onKeyDown);
  return () => target.removeEventListener('keydown', onKeyDown);
}

export const keymapApi: KeymapApi = {
  match,
  isTextInputTarget,
  findConflicts,
  attach,
};
