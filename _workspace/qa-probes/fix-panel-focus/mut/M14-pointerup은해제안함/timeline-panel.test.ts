// 레이어 패널·타임라인의 순수 함수 검사. Vitest 환경이 node라 DOM 조립 부분은 브라우저 검증에서 본다.
// 단, 마우스 조작 뒤 초점 해제(fix-panel-focus)는 패널이 쓰는 DOM API만 흉내 낸 가짜 DOM에 두 패널을 실제로 만들어 확인한다.
// actionsApi는 쓰지 않는다. 패널이 만든 액션을 앞 웨이브의 commandsApi 명령으로 옮겨
// 실제 저장소(storeApi)와 히스토리에서 목록 변화와 실행 취소를 확인한다.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandsApi } from '../../../../../src/core/commands';
import { documentApi } from '../../../../../src/core/document';
import { storeApi } from '../../../../../src/core/store';
import type { Action, CoreAction, EditorState, EditorStore, PixelDocument, StoreChange } from '../../../../../src/core/types';
import { keymapApi } from '../../../../../src/ui/keymap';
import {
  createLayersPanel,
  editKeyIntent,
  FOCUS_TRACK_IDLE,
  focusTrackStep,
  type FocusTrackEvent,
  layerButtonStates,
  layerMoveAction,
  layerRowsTopDown,
  layersPanelShouldUpdate,
  opacityAction,
  opacityToPercent,
  renameAction,
  shortcutHint,
  visibilityAction,
} from './layers-panel';
import {
  createTimelinePanel,
  durationCommit,
  frameButtonStates,
  frameCells,
  frameMoveAction,
  frameSelectAction,
  onionCountAction,
  parseDurationInput,
  playButtonLabel,
  TIMELINE_ACTIONS,
  timelineShouldUpdate,
} from './timeline-panel';
import { DEFAULT_KEYMAP, UI_DATA_ATTRS, UI_THEME_VARS, type Dispatch, type Panel } from '../../../../../src/ui/types';

// ─────────────────────────────────────────────────────────────
// 고정 자료
// ─────────────────────────────────────────────────────────────

/** 4×4 문서에 레이어 3개(l1 맨 아래, l3 맨 위). 이름은 참고 화풍 작업 순서(몸·외곽선·장식) */
function threeLayerDoc(): PixelDocument {
  const doc = documentApi.create({ width: 4, height: 4 });
  doc.layers[0].name = '몸';
  doc.layers.push(documentApi.makeLayer(doc, '외곽선'));
  doc.layers.push(documentApi.makeLayer(doc, '장식'));
  return doc;
}

function ids(layers: readonly { readonly id: string }[]): string[] {
  return layers.map((l) => l.id);
}

function names(layers: readonly { readonly name: string }[]): string[] {
  return layers.map((l) => l.name);
}

/**
 * 패널이 보내는 레이어·프레임 액션 중 문서를 바꾸는 것만 앞 웨이브 명령으로 옮겨 실행한다(테스트 전용 가짜).
 * 문서 밖 상태(선택·어니언 등)는 다루지 않는다. 명령을 만든 즉시 execute한다(계약 CommandsApi 주석).
 */
function execute(store: EditorStore, action: CoreAction): void {
  const s = store.getState();
  const doc = s.doc;
  switch (action.type) {
    case 'layer.add': {
      const at = documentApi.layerIndex(doc, s.activeLayerId) + 1;
      store.history.execute(commandsApi.addLayer(doc, at));
      return;
    }
    case 'layer.remove': {
      const cmd = commandsApi.removeLayer(doc, action.layerId ?? s.activeLayerId);
      if (cmd !== null) store.history.execute(cmd);
      return;
    }
    case 'layer.move': {
      const cmd = commandsApi.moveLayer(doc, action.layerId, action.toIndex);
      if (cmd !== null) store.history.execute(cmd);
      return;
    }
    case 'layer.setProps': {
      const cmd = commandsApi.setLayerProps(doc, action.layerId ?? s.activeLayerId, action.props);
      if (cmd !== null) store.history.execute(cmd);
      return;
    }
    case 'frame.setDuration': {
      const cmd = commandsApi.setFrameDuration(doc, action.index ?? s.activeFrame, action.ms);
      if (cmd !== null) store.history.execute(cmd);
      return;
    }
    case 'frame.move': {
      const cmd = commandsApi.moveFrame(doc, action.from, action.to);
      if (cmd !== null) store.history.execute(cmd);
      return;
    }
    default:
      throw new Error(`테스트 가짜가 처리하지 않는 액션: ${action.type}`);
  }
}

function must<T>(v: T | null): T {
  if (v === null) throw new Error('null이 아니어야 한다');
  return v;
}

function change(keys: (keyof EditorState)[], kinds: StoreChange['doc'], live = false): StoreChange {
  return { keys: new Set(keys), doc: kinds, live };
}

// ─────────────────────────────────────────────────────────────
// 수용 기준
// ─────────────────────────────────────────────────────────────

describe('layerRowsTopDown은 doc.layers의 역순(맨 위 레이어 먼저)이다', () => {
  it('레이어 3개: l3(장식) → l2(외곽선) → l1(몸) 순서이고 원본 배열은 그대로다', () => {
    const doc = threeLayerDoc();
    const rows = layerRowsTopDown(doc);
    expect(ids(rows)).toEqual(['l3', 'l2', 'l1']);
    expect(names(rows)).toEqual(['장식', '외곽선', '몸']);
    expect(ids(doc.layers)).toEqual(['l1', 'l2', 'l3']);
    // 같은 레이어 객체를 가리킨다(행이 실제 레이어 값을 보인다)
    expect(rows[0]).toBe(doc.layers[2]);
  });

  it('레이어가 하나뿐인 문서는 행 하나', () => {
    const doc = documentApi.create({ width: 1, height: 1 });
    expect(ids(layerRowsTopDown(doc))).toEqual(['l1']);
  });
});

describe("parseDurationInput('120')=120, ('5')=10, ('99999')=65535, ('abc')=null, ('')=null이다", () => {
  it('수용 기준의 다섯 값', () => {
    expect(parseDurationInput('120')).toBe(120);
    expect(parseDurationInput('5')).toBe(10);
    expect(parseDurationInput('99999')).toBe(65535);
    expect(parseDurationInput('abc')).toBeNull();
    expect(parseDurationInput('')).toBeNull();
  });

  it('경계값과 그 밖의 입력', () => {
    expect(parseDurationInput('10')).toBe(10);
    expect(parseDurationInput('65535')).toBe(65535);
    expect(parseDurationInput('65536')).toBe(65535);
    expect(parseDurationInput('9')).toBe(10);
    expect(parseDurationInput('0')).toBe(10);
    expect(parseDurationInput('-3')).toBe(10);
    expect(parseDurationInput('  250  ')).toBe(250);
    expect(parseDurationInput('12.6')).toBe(13);
    expect(parseDurationInput('   ')).toBeNull();
    expect(parseDurationInput('12abc')).toBeNull();
    expect(parseDurationInput('0x10')).toBeNull();
    expect(parseDurationInput('1e3')).toBeNull();
    expect(parseDurationInput('Infinity')).toBeNull();
  });
});

describe('(브라우저) 레이어 추가·삭제·위로·아래로가 목록을 바꾸고 실행 취소할 수 있다', () => {
  it('위로는 doc.layers 인덱스 + 1, 아래로는 - 1, 끝에서는 null', () => {
    const doc = threeLayerDoc();
    expect(layerMoveAction(doc, 'l2', 'up')).toEqual({ type: 'layer.move', layerId: 'l2', toIndex: 2 });
    expect(layerMoveAction(doc, 'l2', 'down')).toEqual({ type: 'layer.move', layerId: 'l2', toIndex: 0 });
    expect(layerMoveAction(doc, 'l3', 'up')).toBeNull();
    expect(layerMoveAction(doc, 'l1', 'down')).toBeNull();
    expect(layerMoveAction(doc, 'l9', 'up')).toBeNull();
  });

  it('버튼 사용 가능 여부: 맨 위는 위로 불가, 맨 아래는 아래로 불가, 하나뿐이면 삭제·이동 불가', () => {
    const doc = threeLayerDoc();
    expect(layerButtonStates(doc, 'l3')).toEqual({ canRemove: true, canMoveUp: false, canMoveDown: true });
    expect(layerButtonStates(doc, 'l2')).toEqual({ canRemove: true, canMoveUp: true, canMoveDown: true });
    expect(layerButtonStates(doc, 'l1')).toEqual({ canRemove: true, canMoveUp: true, canMoveDown: false });
    const single = documentApi.create({ width: 1, height: 1 });
    expect(layerButtonStates(single, 'l1')).toEqual({ canRemove: false, canMoveUp: false, canMoveDown: false });
  });

  it('위로·아래로 액션을 실행하면 화면 목록에서 한 칸 오르내리고, 실행 취소하면 원래 목록이다', () => {
    const store = storeApi.create(threeLayerDoc());
    const doc = store.getState().doc;
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l2', 'l1']);

    execute(store, must(layerMoveAction(doc, 'l2', 'up')));
    expect(ids(layerRowsTopDown(doc))).toEqual(['l2', 'l3', 'l1']);
    store.history.undo();
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l2', 'l1']);

    execute(store, must(layerMoveAction(doc, 'l2', 'down')));
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l1', 'l2']);
    store.history.undo();
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l2', 'l1']);
  });

  it('추가·삭제 뒤 목록이 바뀌고 실행 취소하면 원래 목록이다', () => {
    const store = storeApi.create(threeLayerDoc());
    const doc = store.getState().doc;
    store.set({ activeLayerId: 'l2' });

    execute(store, { type: 'layer.add' });
    // 활성 레이어(l2) 바로 위에 새 레이어 l4
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l4', 'l2', 'l1']);
    store.history.undo();
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l2', 'l1']);

    execute(store, { type: 'layer.remove' });
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l1']);
    store.history.undo();
    expect(ids(layerRowsTopDown(doc))).toEqual(['l3', 'l2', 'l1']);
  });

  it('보이기 체크박스와 불투명도 슬라이더 액션, 실행 취소', () => {
    expect(visibilityAction('l2', false)).toEqual({ type: 'layer.setProps', layerId: 'l2', props: { visible: false } });
    expect(opacityAction('l1', 50)).toEqual({ type: 'layer.setProps', layerId: 'l1', props: { opacity: 0.5 } });
    expect(opacityAction('l1', 35)).toEqual({ type: 'layer.setProps', layerId: 'l1', props: { opacity: 0.35 } });
    expect(opacityAction('l1', 0)).toEqual({ type: 'layer.setProps', layerId: 'l1', props: { opacity: 0 } });
    expect(opacityAction('l1', 150)).toEqual({ type: 'layer.setProps', layerId: 'l1', props: { opacity: 1 } });
    expect(opacityAction('l1', Number.NaN)).toBeNull();
    expect(opacityToPercent(1)).toBe(100);
    expect(opacityToPercent(0.35)).toBe(35);
    expect(opacityToPercent(0)).toBe(0);

    const store = storeApi.create(threeLayerDoc());
    const doc = store.getState().doc;
    execute(store, visibilityAction('l2', false));
    execute(store, must(opacityAction('l2', 40)));
    expect(doc.layers[1].visible).toBe(false);
    expect(doc.layers[1].opacity).toBe(0.4);
    store.history.undo();
    store.history.undo();
    expect(doc.layers[1].visible).toBe(true);
    expect(doc.layers[1].opacity).toBe(1);
  });

  it('레이어 알림에는 다시 그리고, 획 진행 중 화소 알림·hover에는 건너뛴다', () => {
    expect(layersPanelShouldUpdate(null)).toBe(true);
    expect(layersPanelShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['layers'] }))).toBe(true);
    expect(layersPanelShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['replace'] }))).toBe(true);
    expect(layersPanelShouldUpdate(change(['activeLayerId'], null))).toBe(true);
    expect(layersPanelShouldUpdate(change(['doc'], { kinds: ['pixels'] }, true))).toBe(false);
    expect(layersPanelShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['frames', 'pixels'] }))).toBe(false);
    expect(layersPanelShouldUpdate(change(['hover'], null))).toBe(false);
  });

  it('새 레이어 버튼 툴팁의 단축키 안내는 계약 단축키 표(Shift+N)와 같다', () => {
    expect(shortcutHint('layer.add')).toBe('Shift+N');
    expect(shortcutHint('frame.duplicate')).toBe('Alt+N');
    expect(shortcutHint('onion.toggle')).toBe('F3');
    expect(shortcutHint('preview.togglePlay')).toBe('Enter');
    expect(shortcutHint('layer.remove')).toBeNull();
  });
});

describe('(브라우저) 이름 입력칸에서 Enter는 이름을 바꾸고 Esc는 원래 이름을 유지한다', () => {
  it('Enter·숫자패드 Enter는 확정, Esc는 취소, 한글 조합 중 Enter와 다른 키는 무시', () => {
    expect(editKeyIntent({ code: 'Enter', key: 'Enter' })).toBe('commit');
    expect(editKeyIntent({ code: 'NumpadEnter', key: 'Enter' })).toBe('commit');
    expect(editKeyIntent({ code: 'Escape', key: 'Escape' })).toBe('cancel');
    // 한글 조합 중 Enter(Chrome: isComposing, Safari: keyCode 229)
    expect(editKeyIntent({ code: 'Enter', key: 'Enter', isComposing: true })).toBeNull();
    expect(editKeyIntent({ code: 'Enter', key: 'Process', keyCode: 229 })).toBeNull();
    expect(editKeyIntent({ code: 'KeyA', key: 'ㅁ' })).toBeNull();
  });

  it('확정 값은 앞뒤 공백을 지운 새 이름이고, 빈 값·같은 이름이면 보낼 것이 없다', () => {
    const doc = threeLayerDoc();
    const body = doc.layers[0];
    expect(renameAction(body, '  몸통 ')).toEqual({ type: 'layer.setProps', layerId: 'l1', props: { name: '몸통' } });
    expect(renameAction(body, '몸')).toBeNull();
    expect(renameAction(body, '   ')).toBeNull();
  });

  it('Enter로 바꾼 이름은 실행 취소로 되돌아가고, Esc(액션 없음)는 이름을 그대로 둔다', () => {
    const store = storeApi.create(threeLayerDoc());
    const doc = store.getState().doc;
    // Esc: 패널은 renameAction을 부르지 않으므로 문서와 히스토리가 그대로다
    expect(names(layerRowsTopDown(doc))).toEqual(['장식', '외곽선', '몸']);
    expect(store.history.undoDepth()).toBe(0);

    execute(store, must(renameAction(doc.layers[1], '시안 외곽선')));
    expect(names(layerRowsTopDown(doc))).toEqual(['장식', '시안 외곽선', '몸']);
    store.history.undo();
    expect(names(layerRowsTopDown(doc))).toEqual(['장식', '외곽선', '몸']);
  });
});

describe('(브라우저) 프레임 칸 수가 frames 길이와 같고, 칸을 누르면 activeFrame이 바뀌며, 시간 입력이 frame.setDuration으로 반영된다', () => {
  function threeFrameStore(): EditorStore {
    const store = storeApi.create(documentApi.create({ width: 4, height: 4 }));
    const doc = store.getState().doc;
    store.history.execute(commandsApi.addFrame(doc, 1, 120));
    store.history.execute(commandsApi.addFrame(doc, 2, 80));
    store.history.clear();
    return store;
  }

  it('칸 정보: frames 수만큼, data-frame은 0부터, 화면 번호는 1부터, 활성 칸 표시', () => {
    const store = threeFrameStore();
    expect(frameCells(store.getState().doc, 1)).toEqual([
      { index: 0, label: '1', duration: 100, active: false },
      { index: 1, label: '2', duration: 120, active: true },
      { index: 2, label: '3', duration: 80, active: false },
    ]);
    const single = documentApi.create({ width: 1, height: 1 });
    expect(frameCells(single, 0)).toEqual([{ index: 0, label: '1', duration: 100, active: true }]);
  });

  it('칸을 누르면 그 인덱스로 frame.select를 보내고, 저장소에 반영되면 활성 칸이 옮겨진다', () => {
    expect(frameSelectAction(2)).toEqual({ type: 'frame.select', index: 2 });
    const store = threeFrameStore();
    store.set({ activeFrame: 2 });
    expect(frameCells(store.getState().doc, store.getState().activeFrame).map((c) => c.active)).toEqual([false, false, true]);
  });

  it('시간 입력 확정: 숫자면 frame.setDuration(자른 값), 같은 값이면 보내지 않음, 숫자가 아니면 오류', () => {
    expect(durationCommit('250', 1, 120)).toEqual({ kind: 'set', ms: 250, action: { type: 'frame.setDuration', index: 1, ms: 250 } });
    expect(durationCommit('5', 0, 100)).toEqual({ kind: 'set', ms: 10, action: { type: 'frame.setDuration', index: 0, ms: 10 } });
    expect(durationCommit('120', 1, 120)).toEqual({ kind: 'unchanged', ms: 120 });
    expect(durationCommit('3', 0, 10)).toEqual({ kind: 'unchanged', ms: 10 });
    expect(durationCommit('abc', 1, 120)).toEqual({ kind: 'invalid' });
    expect(durationCommit('', 1, 120)).toEqual({ kind: 'invalid' });
  });

  it('시간 액션을 실행하면 그 프레임 시간이 바뀌고 실행 취소하면 원래 시간이다', () => {
    const store = threeFrameStore();
    const doc = store.getState().doc;
    const r = durationCommit('250', 1, 120);
    if (r.kind !== 'set') throw new Error('set이어야 한다');
    execute(store, r.action);
    expect(doc.frames.map((f) => f.duration)).toEqual([100, 250, 80]);
    store.history.undo();
    expect(doc.frames.map((f) => f.duration)).toEqual([100, 120, 80]);
  });

  it('← → 이동 액션과 버튼 사용 가능 여부(처음·끝, 프레임 하나)', () => {
    expect(frameMoveAction(3, 0, 'left')).toBeNull();
    expect(frameMoveAction(3, 0, 'right')).toEqual({ type: 'frame.move', from: 0, to: 1 });
    expect(frameMoveAction(3, 2, 'left')).toEqual({ type: 'frame.move', from: 2, to: 1 });
    expect(frameMoveAction(3, 2, 'right')).toBeNull();
    expect(frameButtonStates(3, 0)).toEqual({ canRemove: true, canMoveLeft: false, canMoveRight: true });
    expect(frameButtonStates(3, 1)).toEqual({ canRemove: true, canMoveLeft: true, canMoveRight: true });
    expect(frameButtonStates(3, 2)).toEqual({ canRemove: true, canMoveLeft: true, canMoveRight: false });
    expect(frameButtonStates(1, 0)).toEqual({ canRemove: false, canMoveLeft: false, canMoveRight: false });

    const store = threeFrameStore();
    const doc = store.getState().doc;
    execute(store, must(frameMoveAction(3, 0, 'right')));
    expect(doc.frames.map((f) => f.duration)).toEqual([120, 100, 80]);
    store.history.undo();
    expect(doc.frames.map((f) => f.duration)).toEqual([100, 120, 80]);
  });

  it('프레임·활성 프레임 알림에는 다시 그리고, 화소·hover 알림에는 건너뛴다', () => {
    expect(timelineShouldUpdate(null)).toBe(true);
    expect(timelineShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['frames', 'pixels'] }))).toBe(true);
    expect(timelineShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['replace'] }))).toBe(true);
    expect(timelineShouldUpdate(change(['activeFrame'], null))).toBe(true);
    expect(timelineShouldUpdate(change(['doc'], { kinds: ['pixels'] }, true))).toBe(false);
    expect(timelineShouldUpdate(change(['doc', 'revision', 'dirty'], { kinds: ['layers'] }))).toBe(false);
    expect(timelineShouldUpdate(change(['hover'], null))).toBe(false);
  });
});

describe('(브라우저) 어니언 스킨 체크박스가 state.onion.enabled를, 재생 버튼이 state.preview.playing을 바꾼다', () => {
  it('체크박스는 onion.toggle, 재생 버튼은 preview.togglePlay를 보낸다', () => {
    expect(TIMELINE_ACTIONS.onionToggle).toEqual({ type: 'onion.toggle' });
    expect(TIMELINE_ACTIONS.playToggle).toEqual({ type: 'preview.togglePlay' });
    expect(TIMELINE_ACTIONS.add).toEqual({ type: 'frame.add' });
    expect(TIMELINE_ACTIONS.duplicate).toEqual({ type: 'frame.duplicate' });
    expect(TIMELINE_ACTIONS.remove).toEqual({ type: 'frame.remove' });
  });

  it('재생 버튼 문구는 상태에 따라 재생·정지', () => {
    expect(playButtonLabel(false)).toBe('재생');
    expect(playButtonLabel(true)).toBe('정지');
  });

  it('이전·다음 장 수 선택은 0~3만 onion.set으로 보낸다', () => {
    expect(onionCountAction('before', '0')).toEqual({ type: 'onion.set', patch: { before: 0 } });
    expect(onionCountAction('before', '2')).toEqual({ type: 'onion.set', patch: { before: 2 } });
    expect(onionCountAction('after', '3')).toEqual({ type: 'onion.set', patch: { after: 3 } });
    expect(onionCountAction('after', '4')).toBeNull();
    expect(onionCountAction('before', '-1')).toBeNull();
    expect(onionCountAction('before', 'x')).toBeNull();
  });

  it('onion·preview 키가 바뀐 알림에 패널이 다시 그려진다(체크 표시·버튼 문구가 상태를 따른다)', () => {
    expect(timelineShouldUpdate(change(['onion'], null))).toBe(true);
    expect(timelineShouldUpdate(change(['preview'], null))).toBe(true);
  });
});

describe("timeline.css에서 var(--…)로 쓰는 이름은 모두 계약 UI_THEME_VARS의 키이고, timeline.css에 '--pxe-'로 시작하는 변수 정의(이름: 값)가 없다(파일 검색으로 확인)", () => {
  const css = readFileSync(fileURLToPath(new URL('./timeline.css', import.meta.url)), 'utf8');
  const keys = new Set(Object.keys(UI_THEME_VARS));

  it('var(--…) 이름이 모두 계약 키다', () => {
    const used = [...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !keys.has(name))).toEqual([]);
  });

  it("'--pxe-'로 시작하는 변수 정의가 없다(다른 이름의 사용자 변수 정의도 없다)", () => {
    expect(css.match(/--pxe-[A-Za-z0-9_-]*\s*:/g)).toBeNull();
    expect(css.match(/(^|[\s;{])--[A-Za-z0-9_-]+\s*:/g)).toBeNull();
  });

  it('색 값을 직접 쓰지 않는다(#hex, rgb(), hsl() 없음)', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
    expect(css.match(/\b(rgba?|hsla?)\(/g)).toBeNull();
  });

  it('두 패널 파일이 모두 ./timeline.css를 import한다', () => {
    for (const file of ['./layers-panel.ts', './timeline-panel.ts']) {
      const src = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(src).toMatch(/^import '\.\/timeline\.css';$/m);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// fix-panel-focus: 마우스 조작 뒤 초점 해제
// ─────────────────────────────────────────────────────────────

/** 이벤트를 차례로 넘기고, 이벤트마다 초점을 풀었는지 모은다 */
function releases(events: readonly FocusTrackEvent[]): boolean[] {
  let state = FOCUS_TRACK_IDLE;
  return events.map((ev) => {
    const r = focusTrackStep(state, ev);
    state = r.state;
    return r.release;
  });
}

/** range·체크박스·label 글자를 누름(포인터를 떼기만 해도 풀 수 있다) */
const DOWN: FocusTrackEvent = { type: 'pointerdown', releaseOnPointerUp: true };
/** select 자신을 누름(펼침 목록이 열려 change를 기다린다) */
const DOWN_SELECT: FocusTrackEvent = { type: 'pointerdown', releaseOnPointerUp: false };
const UP: FocusTrackEvent = { type: 'pointerup' };
const KEY: FocusTrackEvent = { type: 'keydown' };
const CHANGE: FocusTrackEvent = { type: 'change' };
const CLICK: FocusTrackEvent = { type: 'click' };

describe('초점 해제 판단 함수는 pointerdown 뒤에 일어난 change·click이면 해제, pointerdown 없이 일어난 change·click(키보드)이면 유지를 돌려준다', () => {
  it('pointerdown 뒤에 일어난 change·click은 해제', () => {
    // 슬라이더를 끌어 놓음: pointerdown → change → (다음 작업에서) pointerup 판단
    expect(releases([DOWN, CHANGE, UP])).toEqual([false, true, false]);
    // 체크박스를 누름: pointerdown → click → pointerup 판단
    expect(releases([DOWN, CLICK, UP])).toEqual([false, true, false]);
    // select를 눌러 펼친 뒤 항목을 고름: pointerdown → pointerup 판단 → change
    expect(releases([DOWN_SELECT, UP, CHANGE])).toEqual([false, false, true]);
  });

  it('pointerdown 없이 일어난 change·click(키보드)은 유지', () => {
    expect(releases([CHANGE])).toEqual([false]);
    expect(releases([CLICK])).toEqual([false]);
    // Tab으로 온 슬라이더에서 →를 두 번
    expect(releases([KEY, CHANGE, KEY, CHANGE])).toEqual([false, false, false, false]);
    // Space로 체크박스 토글: keydown → click(detail 0)
    expect(releases([KEY, CLICK])).toEqual([false, false]);
    // 이 컨트롤에서 누르지 않은 pointerup만 와도 풀지 않는다
    expect(releases([UP])).toEqual([false]);
  });

  it('pointerdown 뒤라도 키를 누르면 그 뒤 change는 키보드 조작이라 유지', () => {
    expect(releases([DOWN, KEY, CHANGE])).toEqual([false, false, false]);
    expect(releases([DOWN_SELECT, UP, KEY, CHANGE])).toEqual([false, false, false, false]);
  });

  it('한 번 해제한 뒤에는 처음 상태로 돌아가 다음 키보드 change를 해제하지 않는다', () => {
    expect(releases([DOWN, CHANGE, UP, CHANGE, KEY, CHANGE])).toEqual([false, true, false, false, false, false]);
    expect(releases([DOWN, CLICK, UP, KEY, CLICK])).toEqual([false, true, false, false, false]);
  });

  it('값이 그대로라 change가 없는 슬라이더 누름, label 글자 누름은 포인터를 뗀 뒤 해제', () => {
    expect(releases([DOWN, UP])).toEqual([false, true]);
    expect(releases([DOWN, UP, CHANGE])).toEqual([false, true, false]);
  });

  it('펼침 목록을 연 select는 포인터를 떼도 change까지 초점을 둔다', () => {
    expect(releases([DOWN_SELECT, UP])).toEqual([false, false]);
    expect(releases([DOWN_SELECT, UP, UP, CHANGE])).toEqual([false, false, false, true]);
  });
});

// ─────────────────────────────────────────────────────────────
// 가짜 DOM: 두 패널이 쓰는 DOM API만 흉내 낸다. 초점(activeElement)과 이벤트 전파(부모로 올라감, stopPropagation)를 갖는다.
// 브라우저 순서를 따른다: 마우스로 누르면 mousedown 기본 동작으로 초점이 먼저 옮겨 가고, 그다음 pointerdown·pointerup,
// 같은 작업 안에서 click·change가 이어진다. 패널이 pointerup 뒤로 미룬 판단은 다음 작업(nextTask)에서 끝난다.
// ─────────────────────────────────────────────────────────────

interface FakeEventInit {
  readonly detail?: number;
  readonly code?: string;
}

class FakeEvent {
  readonly type: string;
  readonly target: FakeElement;
  readonly detail: number;
  readonly code: string;
  readonly key = '';
  readonly isComposing = false;
  readonly keyCode = 0;
  defaultPrevented = false;
  propagationStopped = false;
  constructor(type: string, target: FakeElement, init: FakeEventInit) {
    this.type = type;
    this.target = target;
    this.detail = init.detail ?? 0;
    this.code = init.code ?? '';
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

type FakeListener = (ev: FakeEvent) => void;

class FakeListenerMap {
  private readonly map = new Map<string, FakeListener[]>();
  add(type: string, fn: FakeListener): void {
    const list = this.map.get(type) ?? [];
    // 브라우저처럼 같은 함수를 두 번 붙이지 않는다
    if (!list.includes(fn)) list.push(fn);
    this.map.set(type, list);
  }
  remove(type: string, fn: FakeListener): void {
    this.map.set(
      type,
      (this.map.get(type) ?? []).filter((f) => f !== fn),
    );
  }
  call(ev: FakeEvent): void {
    for (const fn of [...(this.map.get(ev.type) ?? [])]) fn(ev);
  }
  count(type: string): number {
    return (this.map.get(type) ?? []).length;
  }
}

class FakeClassList {
  private readonly classes: Set<string>;
  constructor(classes: Set<string>) {
    this.classes = classes;
  }
  add(...names: string[]): void {
    for (const n of names) this.classes.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.classes.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.classes.has(name);
    if (on) this.classes.add(name);
    else this.classes.delete(name);
    return on;
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  parent: FakeElement | null = null;
  readonly kids: FakeElement[] = [];
  readonly classes = new Set<string>();
  readonly classList = new FakeClassList(this.classes);
  readonly attrs = new Map<string, string>();
  private readonly listeners = new FakeListenerMap();
  title = '';
  type = '';
  name = '';
  value = '';
  min = '';
  max = '';
  step = '';
  inputMode = '';
  autocomplete = '';
  hidden = false;
  disabled = false;
  checked = false;
  /** blur()를 부른 횟수 */
  blurCalls = 0;
  private ownText = '';

  constructor(tag: string, owner: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = owner;
  }
  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(v: string) {
    this.classes.clear();
    for (const n of v.split(/\s+/)) if (n !== '') this.classes.add(n);
  }
  get textContent(): string {
    return this.ownText + this.kids.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    for (const c of this.kids) c.parent = null;
    this.kids.length = 0;
    this.ownText = v;
  }
  /** HTMLCollection 중 패널이 쓰는 item()만 */
  get children(): { readonly length: number; item(i: number): FakeElement | null } {
    const kids = this.kids;
    return { length: kids.length, item: (i: number) => kids[i] ?? null };
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
    node.remove();
    const i = ref === null ? -1 : this.kids.indexOf(ref);
    if (i < 0) this.kids.push(node);
    else this.kids.splice(i, 0, node);
    node.parent = this;
    return node;
  }
  appendChild(node: FakeElement): FakeElement {
    return this.insertBefore(node, null);
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.insertBefore(n, null);
  }
  after(node: FakeElement): void {
    const p = this.parent;
    if (p === null) return;
    node.remove();
    p.insertBefore(node, p.kids[p.kids.indexOf(this) + 1] ?? null);
  }
  remove(): void {
    if (this.parent === null) return;
    const i = this.parent.kids.indexOf(this);
    if (i >= 0) this.parent.kids.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: FakeListener): void {
    this.listeners.add(type, fn);
  }
  removeEventListener(type: string, fn: FakeListener): void {
    this.listeners.remove(type, fn);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    this.blurCalls++;
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  scrollIntoView(): void {}
  select(): void {}
  /** 이 요소에서 이벤트를 일으키고 부모 쪽으로 올려 보낸다(stopPropagation하면 멈춘다) */
  dispatch(type: string, init: FakeEventInit = {}): FakeEvent {
    const ev = new FakeEvent(type, this, init);
    for (let el: FakeElement | null = this; el !== null && !ev.propagationStopped; el = el.parent) el.listeners.call(ev);
    return ev;
  }
}

class FakeDocument {
  readonly body: FakeElement;
  activeElement: FakeElement;
  readonly created: FakeElement[] = [];
  private readonly listeners = new FakeListenerMap();
  constructor() {
    this.body = new FakeElement('body', this);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag, this);
    this.created.push(el);
    return el;
  }
  addEventListener(type: string, fn: FakeListener): void {
    this.listeners.add(type, fn);
  }
  removeEventListener(type: string, fn: FakeListener): void {
    this.listeners.remove(type, fn);
  }
  /** 문서에 붙은 처리기를 부른다(포인터를 뗀 곳이 컨트롤 밖이어도 문서까지는 올라온다) */
  fire(type: string): void {
    this.listeners.call(new FakeEvent(type, this.body, {}));
  }
  listenerCount(type: string): number {
    return this.listeners.count(type);
  }
}

let fakeDoc = new FakeDocument();

function installFakeDocument(): void {
  fakeDoc = new FakeDocument();
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
}

function removeFakeDocument(): void {
  Reflect.deleteProperty(globalThis, 'document');
}

/** 패널이 돌려준 el(타입은 HTMLElement)에 해당하는 가짜 요소 */
function fakeOf(el: unknown): FakeElement {
  const f = fakeDoc.created.find((e) => Object.is(e, el));
  if (f === undefined) throw new Error('가짜 문서가 만든 요소가 아니다');
  return f;
}

function descendants(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [root];
  for (const c of root.kids) out.push(...descendants(c));
  return out;
}

function findOne(root: FakeElement, pred: (e: FakeElement) => boolean, what: string): FakeElement {
  const found = descendants(root).filter(pred);
  if (found.length !== 1) throw new Error(`${what} 요소가 ${found.length}개다`);
  return found[0];
}

const byClass = (root: FakeElement, cls: string): FakeElement => findOne(root, (e) => e.classes.has(cls), `.${cls}`);
const byText = (root: FakeElement, tag: string, text: string): FakeElement =>
  findOne(root, (e) => e.tagName === tag.toUpperCase() && e.textContent === text, `${tag} '${text}'`);

/** 실패 메시지에 순환 참조가 있는 가짜 요소 전체가 찍히지 않도록 요소를 이름으로 비교한다 */
function nameOf(el: FakeElement): string {
  if (el.name !== '') return `${el.tagName}[name=${el.name}]`;
  return el.classes.size > 0 ? `${el.tagName}.${[...el.classes].join('.')}` : el.tagName;
}

/** 지금 초점이 있는 요소의 이름. 초점이 없으면 'BODY' */
function focused(): string {
  return nameOf(fakeDoc.activeElement);
}

function parentOf(el: FakeElement): FakeElement {
  if (el.parent === null) throw new Error('부모가 없다');
  return el.parent;
}

/**
 * 패널과 단축키가 보내는 액션 중 이 검사에 나오는 것만 반영하는 가짜 디스패치.
 * 문서 변경은 앞 웨이브 명령(execute)으로 하고, 문서 밖 상태는 계약 주석대로 저장소에 넣는다
 */
function applyForPanels(store: EditorStore, action: Action): void {
  const s = store.getState();
  switch (action.type) {
    case 'layer.setProps':
      execute(store, action);
      return;
    case 'onion.toggle':
      store.set({ onion: { ...s.onion, enabled: !s.onion.enabled } });
      return;
    case 'onion.set':
      store.set({ onion: { ...s.onion, ...action.patch } });
      return;
    case 'frame.next':
      store.set({ activeFrame: Math.min(s.activeFrame + 1, s.doc.frames.length - 1) });
      return;
    case 'tool.select':
      store.set({ tool: action.tool });
      return;
    default:
      throw new Error(`가짜 디스패치가 처리하지 않는 액션: ${action.type}`);
  }
}

interface Mounted {
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
  /** 패널·단축키가 보낸 액션 기록 */
  readonly actions: Action[];
  readonly layers: FakeElement;
  readonly timeline: FakeElement;
  readonly opacity: FakeElement;
  readonly onion: FakeElement;
  readonly before: FakeElement;
  readonly after: FakeElement;
  visibleOf(layerId: string): FakeElement;
}

/** 두 패널을 가짜 DOM에 만들고, 조립 코드(main.ts)처럼 저장소 알림마다 update를 부른다 */
function mount(store: EditorStore): Mounted {
  const actions: Action[] = [];
  const dispatch: Dispatch = (action) => {
    actions.push(action);
    applyForPanels(store, action);
    return { ok: true };
  };
  const panels: Panel[] = [createLayersPanel({ store, dispatch }), createTimelinePanel({ store, dispatch })];
  store.subscribe((c) => {
    for (const p of panels) p.update(store.getState(), c);
  });
  for (const p of panels) p.update(store.getState(), null);
  const layers = fakeOf(panels[0].el);
  const timeline = fakeOf(panels[1].el);
  return {
    store,
    dispatch,
    actions,
    layers,
    timeline,
    opacity: byClass(layers, 'pxe-layer-opacity-range'),
    onion: byClass(timeline, 'pxe-timeline-onion'),
    before: findOne(timeline, (e) => e.name === 'onion-before', 'select onion-before'),
    after: findOne(timeline, (e) => e.name === 'onion-after', 'select onion-after'),
    visibleOf: (layerId) =>
      byClass(
        findOne(layers, (e) => e.getAttribute(UI_DATA_ATTRS.layerId) === layerId, `레이어 행 ${layerId}`),
        'pxe-layer-visible',
      ),
  };
}

/** 다음 작업까지 기다린다(패널이 pointerup 뒤로 미룬 판단이 끝나도록) */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 슬라이더를 마우스로 끌어 놓는다: 초점 → pointerdown → 끄는 동안 input → 문서 pointerup → change → 다음 작업 */
async function mouseDragRange(range: FakeElement, to: number): Promise<void> {
  range.focus();
  range.dispatch('pointerdown');
  range.value = String(to);
  range.dispatch('input');
  fakeDoc.fire('pointerup');
  range.dispatch('change');
  await nextTask();
}

/** 체크박스를 마우스로 누른다: 초점 → pointerdown → 문서 pointerup → 체크 표시 전환 → click(detail 1) → change → 다음 작업 */
async function mouseClickCheckbox(box: FakeElement): Promise<void> {
  box.focus();
  box.dispatch('pointerdown');
  fakeDoc.fire('pointerup');
  box.checked = !box.checked;
  box.dispatch('click', { detail: 1 });
  box.dispatch('change');
  await nextTask();
}

/** select를 마우스로 눌러 펼친다: 초점 → pointerdown → 문서 pointerup → 다음 작업(펼침 목록이 열린 채) */
async function mouseOpenSelect(sel: FakeElement): Promise<void> {
  sel.focus();
  sel.dispatch('pointerdown');
  fakeDoc.fire('pointerup');
  await nextTask();
}

/** 펼친 목록에서 항목을 마우스로 고른다(목록은 페이지 밖 창이라 페이지에는 change만 온다) */
async function mousePickOption(sel: FakeElement, value: string): Promise<void> {
  sel.value = value;
  sel.dispatch('change');
  await nextTask();
}

/**
 * 브라우저 기본 동작: 슬라이더의 →는 값 + step 뒤 input·change,
 * 체크박스의 Space는 떼는 순간 체크 표시 전환과 click(detail 0)·change
 */
function nativeKeyDefault(el: FakeElement, code: string): void {
  if (el.tagName !== 'INPUT') return;
  if (el.type === 'range' && code === 'ArrowRight') {
    const next = Math.min(Number(el.max), Number(el.value) + Number(el.step));
    if (String(next) === el.value) return;
    el.value = String(next);
    el.dispatch('input');
    el.dispatch('change');
    return;
  }
  if (el.type === 'checkbox' && code === 'Space') {
    el.checked = !el.checked;
    el.dispatch('click', { detail: 0 });
    el.dispatch('change');
  }
}

/**
 * 초점 요소에서 키 하나를 눌렀다 뗀다. keydown은 초점 요소에서 부모로 올라가고, window 단축키 처리기는
 * 계약 keymapApi로 입력 요소(range·select 등)를 대상으로 한 키를 무시한다. 단축키가 처리하지 않았으면 초점 요소의 기본 동작이 일어난다
 */
function pressKey(m: Mounted, code: string): void {
  const target = fakeDoc.activeElement;
  const ev = target.dispatch('keydown', { code });
  if (!keymapApi.isTextInputTarget(target)) {
    const binding = keymapApi.match({ code, key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }, DEFAULT_KEYMAP);
    if (binding !== null) {
      ev.preventDefault();
      void m.dispatch(binding.action);
    }
  }
  if (!ev.defaultPrevented) nativeKeyDefault(target, code);
}

function oneFrameStore(): EditorStore {
  return storeApi.create(documentApi.create({ width: 4, height: 4 }));
}

function twoFrameStore(): EditorStore {
  const store = oneFrameStore();
  store.history.execute(commandsApi.addFrame(store.getState().doc, 1, 100));
  store.history.clear();
  return store;
}

describe('불투명도 슬라이더, 보이기 체크박스, 어니언 체크박스, 어니언 장 수 select 네 요소 모두에 이 처리가 연결되어 있다(가짜 DOM 테스트 또는 소스 검색으로 확인)', () => {
  beforeEach(installFakeDocument);
  afterEach(removeFakeDocument);

  it('불투명도 슬라이더: 마우스로 끌어 놓으면 값을 보내고 초점을 푼다. Tab으로 온 뒤 →는 값을 보내고 초점을 둔다', async () => {
    const m = mount(oneFrameStore());
    await mouseDragRange(m.opacity, 40);
    expect(m.actions).toEqual([{ type: 'layer.setProps', layerId: 'l1', props: { opacity: 0.4 } }]);
    expect(focused()).toBe('BODY');
    expect(m.opacity.blurCalls).toBe(1);
    // 문서에 붙였던 pointerup 처리기를 뗐다
    expect(fakeDoc.listenerCount('pointerup')).toBe(0);
    expect(fakeDoc.listenerCount('pointercancel')).toBe(0);

    m.opacity.focus();
    pressKey(m, 'ArrowRight');
    expect(m.actions.slice(1)).toEqual([{ type: 'layer.setProps', layerId: 'l1', props: { opacity: 0.41 } }]);
    expect(focused()).toBe(nameOf(m.opacity));
  });

  it('불투명도 슬라이더: 값이 그대로라 change가 없는 누름도 포인터를 뗀 뒤 초점을 풀고 액션은 보내지 않는다', async () => {
    const m = mount(oneFrameStore());
    m.opacity.focus();
    m.opacity.dispatch('pointerdown');
    fakeDoc.fire('pointerup');
    // 같은 작업 안에서는 아직 초점이 있다(이어지는 change·click을 기다린다)
    expect(focused()).toBe(nameOf(m.opacity));
    await nextTask();
    expect(focused()).toBe('BODY');
    expect(m.actions).toEqual([]);
  });

  it('보이기 체크박스: 마우스로 누르면 보이기를 보내고 초점을 푼다. 키보드 Space는 보내고 초점을 둔다', async () => {
    const m = mount(oneFrameStore());
    const box = m.visibleOf('l1');
    await mouseClickCheckbox(box);
    expect(m.actions).toEqual([{ type: 'layer.setProps', layerId: 'l1', props: { visible: false } }]);
    expect(focused()).toBe('BODY');
    expect(box.blurCalls).toBe(1);

    box.focus();
    pressKey(m, 'Space');
    expect(m.actions.slice(1)).toEqual([{ type: 'layer.setProps', layerId: 'l1', props: { visible: true } }]);
    expect(focused()).toBe(nameOf(box));
  });

  it('어니언 체크박스: 마우스로 누르면 onion.toggle을 보내고 초점을 푼다. 키보드 Space는 보내고 초점을 둔다', async () => {
    const m = mount(oneFrameStore());
    await mouseClickCheckbox(m.onion);
    expect(m.actions).toEqual([{ type: 'onion.toggle' }]);
    expect(m.store.getState().onion.enabled).toBe(true);
    expect(focused()).toBe('BODY');

    m.onion.focus();
    pressKey(m, 'Space');
    expect(m.actions.slice(1)).toEqual([{ type: 'onion.toggle' }]);
    expect(m.store.getState().onion.enabled).toBe(false);
    expect(focused()).toBe(nameOf(m.onion));
  });

  it('어니언 장 수 select(이전·다음): 펼친 동안에는 초점을 두고, 마우스로 항목을 고르면 onion.set을 보내고 초점을 푼다', async () => {
    const m = mount(oneFrameStore());
    await mouseOpenSelect(m.before);
    expect(focused()).toBe(nameOf(m.before));
    await mousePickOption(m.before, '2');
    expect(focused()).toBe('BODY');

    await mouseOpenSelect(m.after);
    expect(focused()).toBe(nameOf(m.after));
    await mousePickOption(m.after, '3');
    expect(focused()).toBe('BODY');

    expect(m.actions).toEqual([
      { type: 'onion.set', patch: { before: 2 } },
      { type: 'onion.set', patch: { after: 3 } },
    ]);
    expect(m.store.getState().onion).toMatchObject({ before: 2, after: 3 });
  });

  it('어니언 장 수 select: 키보드로 값을 바꾸면(keydown 뒤 change) 초점을 둔다', async () => {
    const m = mount(oneFrameStore());
    m.before.focus();
    m.before.dispatch('keydown', { code: 'ArrowDown' });
    m.before.value = '2';
    m.before.dispatch('change');
    await nextTask();
    expect(m.actions).toEqual([{ type: 'onion.set', patch: { before: 2 } }]);
    expect(focused()).toBe(nameOf(m.before));
    expect(m.before.blurCalls).toBe(0);
  });

  it('label 글자(불투명도·어니언 스킨·이전)를 눌러 초점이 컨트롤로 옮겨 온 경우도 포인터를 뗀 뒤 초점을 푼다', async () => {
    const m = mount(oneFrameStore());

    // '불투명도' 글자: label 기본 동작이 슬라이더에 초점만 준다(값은 그대로)
    const opacityText = byText(m.layers, 'span', '불투명도');
    expect(parentOf(m.opacity) === parentOf(opacityText)).toBe(true);
    opacityText.dispatch('pointerdown');
    fakeDoc.fire('pointerup');
    m.opacity.focus();
    await nextTask();
    expect(focused()).toBe('BODY');

    // '어니언 스킨' 글자: label이 체크박스에 초점을 준 뒤 체크박스를 누른다
    const onionText = byText(m.timeline, 'span', '어니언 스킨');
    expect(parentOf(m.onion) === parentOf(onionText)).toBe(true);
    onionText.dispatch('pointerdown');
    fakeDoc.fire('pointerup');
    m.onion.focus();
    m.onion.checked = !m.onion.checked;
    m.onion.dispatch('click', { detail: 0 });
    m.onion.dispatch('change');
    await nextTask();
    expect(focused()).toBe('BODY');

    // '이전' 글자: label이 select에 초점만 준다(펼치지 않는다)
    const beforeText = byText(m.timeline, 'span', '이전');
    expect(parentOf(m.before) === parentOf(beforeText)).toBe(true);
    beforeText.dispatch('pointerdown');
    fakeDoc.fire('pointerup');
    m.before.focus();
    await nextTask();
    expect(focused()).toBe('BODY');

    expect(m.actions).toEqual([{ type: 'onion.toggle' }]);
  });

  it('소스 검색: 네 요소(슬라이더·보이기·어니언·장 수 select 두 개)에 releaseFocusAfterPointer를 붙인다', () => {
    const layersSrc = readFileSync(fileURLToPath(new URL('./layers-panel.ts', import.meta.url)), 'utf8');
    const timelineSrc = readFileSync(fileURLToPath(new URL('./timeline-panel.ts', import.meta.url)), 'utf8');
    expect(layersSrc).toMatch(/releaseFocusAfterPointer\(opacity, \{ commit: 'change'/);
    expect(layersSrc).toMatch(/releaseFocusAfterPointer\(visible, \{ commit: 'click'/);
    expect(timelineSrc).toMatch(/releaseFocusAfterPointer\(onion, \{ commit: 'click'/);
    expect(timelineSrc).toMatch(/releaseFocusAfterPointer\(before, \{ commit: 'change'.*waitForCommitInside: true/);
    expect(timelineSrc).toMatch(/releaseFocusAfterPointer\(after, \{ commit: 'change'.*waitForCommitInside: true/);
  });
});

describe('(브라우저) 프레임 2개 문서에서 레이어 불투명도 슬라이더를 마우스로 끌어 놓은 뒤 →를 누르면 activeFrame이 1이 되고, 활성 레이어 불투명도와 undoDepth는 →를 누르기 전과 같다', () => {
  beforeEach(installFakeDocument);
  afterEach(removeFakeDocument);

  it('가짜 DOM: 끌어 놓은 뒤 초점이 풀려 →가 단축키(frame.next)로 간다', async () => {
    const store = twoFrameStore();
    const m = mount(store);
    const layer = store.getState().doc.layers[0];
    expect(store.getState().activeFrame).toBe(0);
    // 초점이 슬라이더에 남으면 단축키 처리기가 입력 요소로 보고 →를 무시한다(고치기 전 동작)
    expect(keymapApi.isTextInputTarget(m.opacity)).toBe(true);

    await mouseDragRange(m.opacity, 40);
    expect(layer.opacity).toBe(0.4);
    expect(store.history.undoDepth()).toBe(1);

    pressKey(m, 'ArrowRight');
    expect(store.getState().activeFrame).toBe(1);
    expect(layer.opacity).toBe(0.4);
    expect(store.history.undoDepth()).toBe(1);
    expect(m.actions.map((a) => a.type)).toEqual(['layer.setProps', 'frame.next']);
  });
});

describe('(브라우저) 레이어 보이기 체크박스를 마우스로 누른 뒤 Space를 눌렀다 떼면 visible이 다시 바뀌지 않고 undoDepth는 체크박스를 누르기 전보다 1만 늘어 있다', () => {
  beforeEach(installFakeDocument);
  afterEach(removeFakeDocument);

  it('가짜 DOM: 누른 뒤 초점이 풀려 Space가 체크박스를 다시 누르지 않는다', async () => {
    const store = oneFrameStore();
    const m = mount(store);
    const box = m.visibleOf('l1');
    const layer = store.getState().doc.layers[0];
    expect(store.history.undoDepth()).toBe(0);

    await mouseClickCheckbox(box);
    expect(layer.visible).toBe(false);

    pressKey(m, 'Space');
    expect(layer.visible).toBe(false);
    expect(box.checked).toBe(false);
    expect(store.history.undoDepth()).toBe(1);
  });
});

describe("(브라우저) 펜이 아닌 도구에서 어니언 장 수 select를 마우스로 바꾼 뒤 B를 누르면 tool이 'pen'이 된다", () => {
  beforeEach(installFakeDocument);
  afterEach(removeFakeDocument);

  it('가짜 DOM: 항목을 고른 뒤 초점이 풀려 B가 단축키(tool.select pen)로 간다', async () => {
    const store = oneFrameStore();
    store.set({ tool: 'eraser' });
    const m = mount(store);
    // 초점이 select에 남으면 단축키 처리기가 입력 요소로 보고 B를 무시한다(고치기 전 동작)
    expect(keymapApi.isTextInputTarget(m.before)).toBe(true);

    await mouseOpenSelect(m.before);
    await mousePickOption(m.before, '2');
    expect(store.getState().onion.before).toBe(2);

    pressKey(m, 'KeyB');
    expect(store.getState().tool).toBe('pen');
  });

  it('가짜 DOM: 다음 장 수 select도 같다', async () => {
    const store = oneFrameStore();
    store.set({ tool: 'fill' });
    const m = mount(store);
    await mouseOpenSelect(m.after);
    await mousePickOption(m.after, '0');
    expect(store.getState().onion.after).toBe(0);
    pressKey(m, 'KeyB');
    expect(store.getState().tool).toBe('pen');
  });
});

describe('(브라우저) Tab으로 불투명도 슬라이더에 초점을 옮긴 뒤 →를 누르면 불투명도가 1% 늘어난다(키보드 조작은 그대로)', () => {
  beforeEach(installFakeDocument);
  afterEach(removeFakeDocument);

  it('가짜 DOM: 키보드로 옮겨 온 초점은 풀지 않아 →가 슬라이더 값을 1 올린다', async () => {
    const doc = documentApi.create({ width: 4, height: 4 });
    doc.layers[0].opacity = 0.5;
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.addFrame(doc, 1, 100));
    store.history.clear();
    const m = mount(store);
    expect(m.opacity.value).toBe('50');

    // Tab: pointerdown 없이 초점만 옮겨 온다
    m.opacity.focus();
    pressKey(m, 'ArrowRight');
    await nextTask();
    expect(doc.layers[0].opacity).toBe(0.51);
    expect(focused()).toBe(nameOf(m.opacity));
    expect(store.getState().activeFrame).toBe(0);
    expect(store.history.undoDepth()).toBe(1);

    // 이어서 한 번 더 눌러도 슬라이더에 남는다
    pressKey(m, 'ArrowRight');
    await nextTask();
    expect(doc.layers[0].opacity).toBe(0.52);
    expect(focused()).toBe(nameOf(m.opacity));
  });
});
