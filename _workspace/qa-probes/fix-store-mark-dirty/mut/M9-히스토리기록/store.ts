// 편집 상태 저장소. 문서는 히스토리를 통해서만 바뀌고, 저장소는 히스토리 알림을 받아
// revision·dirty와 불변 조건(활성 프레임 범위, 활성 레이어 존재, 선택 영역)을 맞춘 뒤 구독자에게 알린다.
// 액션 처리는 core-actions(actions.ts)가 맡고 여기서는 하지 않는다.
import { bufferApi } from '../../../../../src/core/buffer';
import { documentApi } from '../../../../../src/core/document';
import { historyApi } from '../../../../../src/core/history';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
} from '../../../../../src/core/types';
import type {
  DocChange,
  EditorState,
  EditorStatePatch,
  EditorStore,
  History,
  LayerId,
  PixelDocument,
  Rect,
  StoreApi,
  StoreChange,
  StoreListener,
} from '../../../../../src/core/types';

type StateKey = keyof EditorState;

// 키를 빠뜨리거나 없는 키를 적으면 타입 검사가 실패하도록 매핑 타입으로 둔다(EditorState가 늘면 여기도 고쳐야 한다)
const STATE_KEY_FLAGS: { readonly [K in StateKey]: true } = {
  doc: true,
  tool: true,
  toolOptions: true,
  primary: true,
  secondary: true,
  activeLayerId: true,
  activeFrame: true,
  selection: true,
  view: true,
  onion: true,
  preview: true,
  effects: true,
  hover: true,
  notice: true,
  dirty: true,
  revision: true,
};

function isStateKey(key: string): key is StateKey {
  return Object.prototype.hasOwnProperty.call(STATE_KEY_FLAGS, key);
}

const STATE_KEYS: readonly StateKey[] = Object.keys(STATE_KEY_FLAGS).filter(isStateKey);

const REPLACE_CHANGE: DocChange = { kinds: ['replace'] };
const LIVE_PIXELS_CHANGE: DocChange = { kinds: ['pixels'] };

function assertUsableDoc(doc: PixelDocument): void {
  // 레이어나 프레임이 없으면 활성 레이어·프레임 불변 조건을 맞출 수 없다
  if (doc.layers.length === 0) throw new Error('레이어가 없는 문서는 편집할 수 없습니다.');
  if (doc.frames.length === 0) throw new Error('프레임이 없는 문서는 편집할 수 없습니다.');
}

function topLayerId(doc: PixelDocument): LayerId {
  return doc.layers[doc.layers.length - 1].id;
}

function initialState(doc: PixelDocument): EditorState {
  assertUsableDoc(doc);
  return {
    doc,
    tool: 'pen',
    toolOptions: DEFAULT_TOOL_OPTIONS,
    primary: DEFAULT_PRIMARY,
    secondary: DEFAULT_SECONDARY,
    activeLayerId: topLayerId(doc),
    activeFrame: 0,
    selection: null,
    view: DEFAULT_VIEW,
    onion: DEFAULT_ONION,
    preview: DEFAULT_PREVIEW,
    effects: DEFAULT_EFFECTS,
    hover: null,
    notice: null,
    dirty: false,
    revision: 0,
  };
}

/**
 * patch를 덮어쓴 새 상태. doc·dirty·revision은 patch에 들어 있어도 무시한다(타입 밖 호출 대비).
 * undefined 값은 "주지 않음"으로 본다. EditorState의 어떤 값도 undefined가 될 수 없기 때문이다.
 */
function applyPatch(prev: EditorState, patch: EditorStatePatch): EditorState {
  return {
    doc: prev.doc,
    tool: patch.tool ?? prev.tool,
    toolOptions: patch.toolOptions ?? prev.toolOptions,
    primary: patch.primary ?? prev.primary,
    secondary: patch.secondary ?? prev.secondary,
    activeLayerId: patch.activeLayerId ?? prev.activeLayerId,
    activeFrame: patch.activeFrame ?? prev.activeFrame,
    selection: patch.selection === undefined ? prev.selection : patch.selection,
    view: patch.view ?? prev.view,
    onion: patch.onion ?? prev.onion,
    preview: patch.preview ?? prev.preview,
    effects: patch.effects ?? prev.effects,
    hover: patch.hover === undefined ? prev.hover : patch.hover,
    notice: patch.notice === undefined ? prev.notice : patch.notice,
    dirty: prev.dirty,
    revision: prev.revision,
  };
}

function clampFrame(index: number, frameCount: number): number {
  if (frameCount <= 0) return 0;
  const i = Number.isFinite(index) ? Math.floor(index) : 0;
  return Math.min(Math.max(i, 0), frameCount - 1);
}

/** 문서 안으로 자른 선택 영역. 자를 필요가 없으면 같은 객체를 돌려줘 === 비교에서 바뀌지 않은 것으로 보이게 한다 */
function clipSelection(sel: Rect | null, doc: PixelDocument): Rect | null {
  if (sel === null) return null;
  const clipped = bufferApi.clipRect(sel, doc.width, doc.height);
  if (clipped === null) return null;
  if (clipped.x === sel.x && clipped.y === sel.y && clipped.w === sel.w && clipped.h === sel.h) return sel;
  return clipped;
}

/**
 * 활성 레이어 id를 정한다. 요청한 id가 문서에 있으면 그대로, 없으면 직전 활성 레이어,
 * 그것도 사라졌으면 직전 활성 레이어가 있던 인덱스의 레이어(그 인덱스가 없으면 맨 위 레이어).
 */
function resolveActiveLayer(doc: PixelDocument, wanted: LayerId, previous: LayerId, previousIndex: number): LayerId {
  if (doc.layers.length === 0) return wanted;
  if (documentApi.layerIndex(doc, wanted) >= 0) return wanted;
  if (documentApi.layerIndex(doc, previous) >= 0) return previous;
  if (previousIndex >= 0 && previousIndex < doc.layers.length) return doc.layers[previousIndex].id;
  return topLayerId(doc);
}

function changedKeys(prev: EditorState, next: EditorState): Set<StateKey> {
  const keys = new Set<StateKey>();
  for (const k of STATE_KEYS) {
    if (prev[k] !== next[k]) keys.add(k);
  }
  return keys;
}

function create(doc: PixelDocument): EditorStore {
  let state = initialState(doc);
  let history: History = historyApi.create(doc);
  let unsubscribeHistory: () => void = () => {};
  // 활성 레이어가 실행 취소 등으로 사라졌을 때 "같은 인덱스"를 고르려고 마지막으로 확인한 인덱스를 기억한다.
  // 알림을 받을 때는 이미 레이어가 빠진 뒤라 문서에서 다시 찾을 수 없기 때문이다.
  let activeLayerIndex = documentApi.layerIndex(doc, state.activeLayerId);
  const listeners: StoreListener[] = [];

  function emit(change: StoreChange): void {
    // 한 구독자가 예외를 던져도 나머지 구독자는 알림을 받게 하고, 첫 예외를 마지막에 다시 던진다
    let failed = false;
    let firstError: unknown = null;
    for (const listener of listeners.slice()) {
      if (!listeners.includes(listener)) continue;
      try {
        listener(change);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
      }
    }
    if (failed) throw firstError;
  }

  /** 불변 조건을 맞춘다. 바꿀 것이 없으면 next를 그대로 돌려준다 */
  function normalize(prev: EditorState, next: EditorState): EditorState {
    const d = next.doc;
    const activeFrame = clampFrame(next.activeFrame, d.frames.length);
    const activeLayerId = resolveActiveLayer(d, next.activeLayerId, prev.activeLayerId, activeLayerIndex);
    const selection = clipSelection(next.selection, d);
    if (activeFrame === next.activeFrame && activeLayerId === next.activeLayerId && selection === next.selection) {
      return next;
    }
    return { ...next, activeFrame, activeLayerId, selection };
  }

  function commit(next: EditorState): void {
    state = next;
    activeLayerIndex = documentApi.layerIndex(next.doc, next.activeLayerId);
  }

  function onHistoryChange(source: History, change: DocChange): void {
    // 교체된 옛 히스토리의 알림은 구독을 끊었어도 한 번 더 걸러 둔다
    if (source !== history) return;
    const prev = state;
    const next = normalize(prev, { ...prev, dirty: true, revision: prev.revision + 1 });
    const keys = changedKeys(prev, next);
    // 문서 객체는 같아도 내용이 바뀌었으므로 'doc'을 넣고, 명세대로 'revision'·'dirty'도 함께 알린다
    keys.add('doc');
    keys.add('revision');
    keys.add('dirty');
    commit(next);
    emit({ keys, doc: change, live: false });
  }

  function attach(h: History): void {
    unsubscribeHistory = h.onChange((change) => onHistoryChange(h, change));
  }

  attach(history);

  const store: EditorStore = {
    getState(): EditorState {
      return state;
    },

    get history(): History {
      return history;
    },

    set(patch: EditorStatePatch): void {
      const prev = state;
      const next = normalize(prev, applyPatch(prev, patch));
      const keys = changedKeys(prev, next);
      if (keys.size === 0) return;
      commit(next);
      emit({ keys, doc: null, live: false });
    },

    replaceDocument(newDoc: PixelDocument): void {
      assertUsableDoc(newDoc);
      // 획 도중 문서가 바뀌면 도구가 옛 셀을 계속 고치지 않도록 진행 중인 트랜잭션을 끝낸다
      history.activeTransaction()?.cancel();
      unsubscribeHistory();
      history = historyApi.create(newDoc);
      attach(history);

      const prev = state;
      const next: EditorState = {
        ...prev,
        doc: newDoc,
        activeLayerId: topLayerId(newDoc),
        activeFrame: 0,
        selection: null,
        hover: null,
        dirty: false,
        revision: prev.revision + 1,
      };
      const keys = changedKeys(prev, next);
      keys.add('doc');
      keys.add('revision');
      keys.add('dirty');
      commit(next);
      emit({ keys, doc: REPLACE_CHANGE, live: false });
    },

    markSaved(): void {
      if (!state.dirty) return;
      commit({ ...state, dirty: false });
      emit({ keys: new Set<StateKey>(['dirty']), doc: null, live: false });
    },

    markDirty(): void {
      // 자동 저장 복원 문서처럼 파일로 저장되지 않은 문서를 표시한다.
      // 히스토리에 넣지 않으므로 실행 취소 단계가 생기지 않고, revision도 올리지 않아 자동 저장이 다시 돌지 않는다
      if (state.dirty) return;
      history.execute({ label: 'x', apply() {}, revert() {}, change: { kinds: ['meta'] } } as never); commit({ ...state, dirty: true });
      emit({ keys: new Set<StateKey>(['dirty']), doc: null, live: false });
    },

    notifyLivePixels(): void {
      // 트랜잭션 진행 중 화면만 다시 그리게 한다. 기록이 아니므로 revision·dirty는 그대로 둔다
      emit({ keys: new Set<StateKey>(['doc']), doc: LIVE_PIXELS_CHANGE, live: true });
    },

    subscribe(listener: StoreListener): () => void {
      // 같은 함수를 두 번 구독해도 해제 함수마다 자기 항목만 지우도록 감싼 함수를 넣는다
      const entry: StoreListener = (change) => listener(change);
      listeners.push(entry);
      return () => {
        const i = listeners.indexOf(entry);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
  return store;
}

export const storeApi: StoreApi = { initialState, create };
