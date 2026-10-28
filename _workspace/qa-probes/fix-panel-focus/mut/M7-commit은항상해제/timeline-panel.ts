// 타임라인 패널: 프레임 칸, 프레임 추가·복제·삭제·좌우 이동, 활성 프레임 시간, 어니언 스킨, 재생·정지.
// 패널은 상태를 직접 바꾸지 않고 dispatch만 한다. 칸은 인덱스 자리마다 하나씩 두고 update에서 내용만 고친다.
import './timeline.css';
import {
  FRAME_DURATION_MAX,
  FRAME_DURATION_MIN,
  type CoreAction,
  type EditorState,
  type PixelDocument,
  type StoreChange,
} from '../../../../../src/core/types';
import { UI_CLASSES, UI_DATA_ATTRS, type Panel, type PanelContext, type PanelFactory } from '../../../../../src/ui/types';
import { actionButton, editKeyIntent, h, releaseFocusAfterMouse, releaseFocusAfterPointer, send, withShortcut } from './layers-panel';

// ─────────────────────────────────────────────────────────────
// 순수 함수(Node 테스트 대상)
// ─────────────────────────────────────────────────────────────

// 부호와 10진수만 받는다. Number('')는 0, Number('0x10')은 16이라 숫자가 아닌 입력을 숫자로 읽어 버리기 때문이다
const DURATION_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * 프레임 시간 입력을 ms 정수로 읽는다. 소수는 반올림하고 FRAME_DURATION_MIN~MAX로 자른다.
 * 숫자가 아니면(빈 문자열 포함) null
 */
export function parseDurationInput(text: string): number | null {
  const t = text.trim();
  if (!DURATION_PATTERN.test(t)) return null;
  const n = Math.round(Number(t));
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, FRAME_DURATION_MIN), FRAME_DURATION_MAX);
}

export interface FrameCellInfo {
  /** 0부터 센 인덱스(data-frame 값) */
  readonly index: number;
  /** 화면 번호(1부터) */
  readonly label: string;
  readonly duration: number;
  readonly active: boolean;
}

/** 프레임 칸 목록. frames 순서(재생 순서) 그대로 하나씩 */
export function frameCells(doc: PixelDocument, activeFrame: number): FrameCellInfo[] {
  return doc.frames.map((f, i) => ({ index: i, label: String(i + 1), duration: f.duration, active: i === activeFrame }));
}

export interface FrameButtonStates {
  readonly canRemove: boolean;
  readonly canMoveLeft: boolean;
  readonly canMoveRight: boolean;
}

/** 마지막 1개는 지울 수 없고, 처음·끝에서는 더 옮길 수 없다 */
export function frameButtonStates(frameCount: number, activeFrame: number): FrameButtonStates {
  return {
    canRemove: frameCount > 1,
    canMoveLeft: activeFrame > 0 && activeFrame < frameCount,
    canMoveRight: activeFrame >= 0 && activeFrame < frameCount - 1,
  };
}

export type FrameMoveDirection = 'left' | 'right';

/** '←'는 활성 프레임을 한 칸 앞으로, '→'는 한 칸 뒤로. 끝에서는 null */
export function frameMoveAction(frameCount: number, activeFrame: number, dir: FrameMoveDirection): CoreAction | null {
  if (activeFrame < 0 || activeFrame >= frameCount) return null;
  const to = dir === 'left' ? activeFrame - 1 : activeFrame + 1;
  if (to < 0 || to >= frameCount) return null;
  return { type: 'frame.move', from: activeFrame, to };
}

export function frameSelectAction(index: number): CoreAction {
  return { type: 'frame.select', index };
}

export type DurationCommit =
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unchanged'; readonly ms: number }
  | { readonly kind: 'set'; readonly ms: number; readonly action: CoreAction };

/** 시간 입력칸 확정(Enter·blur). 숫자가 아니면 invalid, 자른 값이 지금 시간과 같으면 보낼 것이 없다 */
export function durationCommit(text: string, frameIndex: number, currentDuration: number): DurationCommit {
  const ms = parseDurationInput(text);
  if (ms === null) return { kind: 'invalid' };
  if (ms === currentDuration) return { kind: 'unchanged', ms };
  return { kind: 'set', ms, action: { type: 'frame.setDuration', index: frameIndex, ms } };
}

/** 어니언 스킨 이전·다음 장 수 선택지 */
export const ONION_COUNTS: readonly number[] = [0, 1, 2, 3];

export type OnionSide = 'before' | 'after';

/** 장 수 선택 값을 onion.set으로 바꾼다. 0~3 정수가 아니면 null */
export function onionCountAction(side: OnionSide, value: string): CoreAction | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  if (!ONION_COUNTS.includes(n)) return null;
  return side === 'before' ? { type: 'onion.set', patch: { before: n } } : { type: 'onion.set', patch: { after: n } };
}

/** 인자 없이 보내는 버튼·체크박스의 액션. 같은 객체를 data-action 값과 dispatch에 함께 써서 둘이 어긋나지 않게 한다 */
export const TIMELINE_ACTIONS = {
  add: { type: 'frame.add' },
  duplicate: { type: 'frame.duplicate' },
  remove: { type: 'frame.remove' },
  onionToggle: { type: 'onion.toggle' },
  playToggle: { type: 'preview.togglePlay' },
} as const satisfies Record<string, CoreAction>;

/** 재생 버튼 문구. 재생 중이면 누를 때 할 일(정지)을 보인다 */
export function playButtonLabel(playing: boolean): '재생' | '정지' {
  return playing ? '정지' : '재생';
}

/** 이 패널이 다시 그려야 하는 알림인지. 획 진행 중 화소 알림이나 hover처럼 관계없는 알림은 건너뛴다 */
export function timelineShouldUpdate(change: StoreChange | null): boolean {
  if (change === null) return true;
  if (change.keys.has('activeFrame') || change.keys.has('onion') || change.keys.has('preview')) return true;
  if (!change.keys.has('doc')) return false;
  if (change.doc === null) return true;
  return change.doc.kinds.some((k) => k === 'frames' || k === 'replace');
}

// ─────────────────────────────────────────────────────────────
// 패널
// ─────────────────────────────────────────────────────────────

interface CellRefs {
  readonly cell: HTMLButtonElement;
  readonly num: HTMLSpanElement;
  readonly ms: HTMLSpanElement;
}

function onionSelect(side: OnionSide, label: string): HTMLSelectElement {
  const sel = h('select', `${UI_CLASSES.input} pxe-timeline-onion-count`);
  sel.setAttribute(UI_DATA_ATTRS.action, 'onion.set');
  sel.setAttribute('aria-label', label);
  sel.title = label;
  sel.name = `onion-${side}`;
  for (const n of ONION_COUNTS) {
    const opt = h('option', undefined, String(n));
    opt.value = String(n);
    sel.append(opt);
  }
  return sel;
}

export const createTimelinePanel: PanelFactory = (ctx: PanelContext): Panel => {
  const root = h('section', `${UI_CLASSES.panel} pxe-timeline-panel`);
  root.setAttribute('aria-label', '타임라인');
  const title = h('div', UI_CLASSES.panelTitle, '타임라인');

  const body = h('div', 'pxe-timeline-body');

  const strip = h('div', 'pxe-timeline-frames');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', '프레임 목록');

  const controls = h('div', `${UI_CLASSES.row} pxe-timeline-controls`);

  const addBtn = actionButton('추가', TIMELINE_ACTIONS.add.type, '활성 프레임 뒤에 빈 프레임 추가');
  const dupBtn = actionButton('복제', TIMELINE_ACTIONS.duplicate.type, withShortcut('활성 프레임 복제', 'frame.duplicate'));
  const removeBtn = actionButton('삭제', TIMELINE_ACTIONS.remove.type, '활성 프레임 삭제');
  const leftBtn = actionButton('←', 'frame.move', '활성 프레임을 왼쪽으로 옮기기', UI_CLASSES.iconButton);
  const rightBtn = actionButton('→', 'frame.move', '활성 프레임을 오른쪽으로 옮기기', UI_CLASSES.iconButton);

  const durationLabel = h('label', 'pxe-timeline-label');
  const durationText = h('span', undefined, '시간');
  const duration = h('input', `${UI_CLASSES.input} pxe-timeline-duration`);
  duration.type = 'text';
  duration.inputMode = 'numeric';
  duration.autocomplete = 'off';
  duration.setAttribute(UI_DATA_ATTRS.action, 'frame.setDuration');
  duration.setAttribute('aria-label', `활성 프레임 시간(ms, ${FRAME_DURATION_MIN}~${FRAME_DURATION_MAX})`);
  duration.title = `활성 프레임 시간(ms, ${FRAME_DURATION_MIN}~${FRAME_DURATION_MAX}). Enter로 적용`;
  const durationUnit = h('span', undefined, 'ms');
  durationLabel.append(durationText, duration, durationUnit);

  const onionLabel = h('label', 'pxe-timeline-label');
  const onion = h('input', 'pxe-timeline-onion');
  onion.type = 'checkbox';
  onion.setAttribute(UI_DATA_ATTRS.action, TIMELINE_ACTIONS.onionToggle.type);
  onion.title = withShortcut('어니언 스킨 켜기·끄기', 'onion.toggle');
  const onionText = h('span', undefined, '어니언 스킨');
  onionLabel.append(onion, onionText);

  const beforeLabel = h('label', 'pxe-timeline-label');
  const before = onionSelect('before', '어니언 스킨 이전 장 수');
  beforeLabel.append(h('span', undefined, '이전'), before);
  const afterLabel = h('label', 'pxe-timeline-label');
  const after = onionSelect('after', '어니언 스킨 다음 장 수');
  afterLabel.append(h('span', undefined, '다음'), after);

  const playBtn = actionButton('재생', TIMELINE_ACTIONS.playToggle.type, withShortcut('미리보기 재생·정지', 'preview.togglePlay'));
  playBtn.classList.add('pxe-timeline-play');

  const sep1 = h('span', 'pxe-timeline-sep');
  sep1.setAttribute('aria-hidden', 'true');
  const sep2 = h('span', 'pxe-timeline-sep');
  sep2.setAttribute('aria-hidden', 'true');

  controls.append(addBtn, dupBtn, removeBtn, leftBtn, rightBtn, durationLabel, sep1, onionLabel, beforeLabel, afterLabel, sep2, playBtn);
  body.append(strip, controls);
  root.append(title, body);

  const cells: CellRefs[] = [];
  // 사용자가 시간 입력칸에 친 값이 아직 확정되지 않았으면 true. 이때는 상태 값으로 덮어쓰지 않는다
  let durationDirty = false;
  let lastActive = -1;

  function current(): EditorState {
    return ctx.store.getState();
  }

  function makeCell(index: number): CellRefs {
    const cell = h('button', `${UI_CLASSES.button} pxe-timeline-cell`);
    cell.type = 'button';
    cell.setAttribute(UI_DATA_ATTRS.frame, String(index));
    cell.setAttribute(UI_DATA_ATTRS.action, 'frame.select');
    const num = h('span', 'pxe-timeline-num');
    const ms = h('span', 'pxe-timeline-ms');
    cell.append(num, ms);
    releaseFocusAfterMouse(cell);
    // 칸은 인덱스 자리마다 고정이라 클로저의 index가 곧 data-frame 값이다
    cell.addEventListener('click', () => {
      if (current().activeFrame === index) return;
      send(ctx, frameSelectAction(index));
    });
    return { cell, num, ms };
  }

  function setInvalid(on: boolean): void {
    duration.classList.toggle(UI_CLASSES.invalid, on);
    if (on) duration.setAttribute('aria-invalid', 'true');
    else duration.removeAttribute('aria-invalid');
  }

  function activeDuration(state: EditorState): number | null {
    const f = state.doc.frames[state.activeFrame];
    return f === undefined ? null : f.duration;
  }

  /**
   * 입력한 시간을 확정한다. 잘못된 값이면 false.
   * fromBlur이면 잘못된 값을 버리고 상태 값으로 되돌린다(칸을 떠난 뒤 오류 글자가 남지 않게)
   */
  function commitDuration(fromBlur: boolean): boolean {
    if (!durationDirty) return true;
    const s = current();
    const cur = activeDuration(s);
    if (cur === null) return true;
    const r = durationCommit(duration.value, s.activeFrame, cur);
    if (r.kind === 'invalid') {
      if (fromBlur) {
        durationDirty = false;
        setInvalid(false);
        duration.value = String(cur);
      } else {
        setInvalid(true);
      }
      return false;
    }
    durationDirty = false;
    setInvalid(false);
    // 범위로 자른 값을 바로 보인다(예: 5 → 10)
    duration.value = String(r.ms);
    if (r.kind === 'set') send(ctx, r.action);
    return true;
  }

  function render(state: EditorState): void {
    const infos = frameCells(state.doc, state.activeFrame);
    while (cells.length < infos.length) {
      const refs = makeCell(cells.length);
      cells.push(refs);
      strip.append(refs.cell);
    }
    while (cells.length > infos.length) {
      const refs = cells.pop();
      if (refs !== undefined) refs.cell.remove();
    }
    infos.forEach((info, i) => {
      const refs = cells[i];
      refs.num.textContent = info.label;
      refs.ms.textContent = `${info.duration}ms`;
      refs.cell.title = `프레임 ${info.label} · ${info.duration}ms`;
      refs.cell.setAttribute('aria-label', `프레임 ${info.label}, ${info.duration}ms`);
      refs.cell.classList.toggle(UI_CLASSES.active, info.active);
      refs.cell.setAttribute('aria-pressed', info.active ? 'true' : 'false');
    });
    if (state.activeFrame !== lastActive) {
      lastActive = state.activeFrame;
      // 프레임이 많아 가로로 넘칠 때 활성 칸이 보이게 한다. nearest라 이미 보이면 움직이지 않는다
      cells[state.activeFrame]?.cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    const btn = frameButtonStates(state.doc.frames.length, state.activeFrame);
    removeBtn.disabled = !btn.canRemove;
    leftBtn.disabled = !btn.canMoveLeft;
    rightBtn.disabled = !btn.canMoveRight;

    if (!durationDirty) {
      const cur = activeDuration(state);
      duration.value = cur === null ? '' : String(cur);
      setInvalid(false);
    }

    onion.checked = state.onion.enabled;
    before.value = String(state.onion.before);
    after.value = String(state.onion.after);

    const playing = state.preview.playing;
    playBtn.textContent = playButtonLabel(playing);
    playBtn.classList.toggle(UI_CLASSES.active, playing);
    playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }

  addBtn.addEventListener('click', () => send(ctx, TIMELINE_ACTIONS.add));
  dupBtn.addEventListener('click', () => send(ctx, TIMELINE_ACTIONS.duplicate));
  removeBtn.addEventListener('click', () => send(ctx, TIMELINE_ACTIONS.remove));
  leftBtn.addEventListener('click', () => {
    const s = current();
    send(ctx, frameMoveAction(s.doc.frames.length, s.activeFrame, 'left'));
  });
  rightBtn.addEventListener('click', () => {
    const s = current();
    send(ctx, frameMoveAction(s.doc.frames.length, s.activeFrame, 'right'));
  });

  duration.addEventListener('input', () => {
    durationDirty = true;
    setInvalid(false);
  });
  duration.addEventListener('keydown', (e) => {
    const intent = editKeyIntent(e);
    if (intent === null) return;
    // 입력칸의 Enter가 재생·정지 단축키로 번지지 않게 막는다
    e.preventDefault();
    e.stopPropagation();
    if (intent === 'commit') {
      // 확정하면 입력칸을 떠나 , . 같은 프레임 이동 단축키를 바로 쓸 수 있게 한다. 잘못된 값이면 고치도록 남긴다
      if (commitDuration(false)) duration.blur();
    } else {
      durationDirty = false;
      render(current());
      duration.blur();
    }
  });
  duration.addEventListener('blur', () => commitDuration(true));

  onion.addEventListener('change', () => {
    send(ctx, TIMELINE_ACTIONS.onionToggle);
    // 브라우저가 바꿔 둔 체크 표시를 상태 값에 맞춘다
    render(current());
  });
  before.addEventListener('change', () => {
    send(ctx, onionCountAction('before', before.value));
    render(current());
  });
  after.addEventListener('change', () => {
    send(ctx, onionCountAction('after', after.value));
    render(current());
  });
  // 마우스로 조작한 뒤 초점이 남으면 체크박스는 Space가 다시 토글하고, select는 입력 요소로 보여 B·,·.·Enter 단축키가 무시된다.
  // label 글자를 눌러 초점이 옮겨 온 경우도 잡도록 label을 영역으로 넘긴다
  releaseFocusAfterPointer(onion, { commit: 'click', area: onionLabel });
  releaseFocusAfterPointer(before, { commit: 'change', area: beforeLabel, waitForCommitInside: true });
  releaseFocusAfterPointer(after, { commit: 'change', area: afterLabel, waitForCommitInside: true });
  playBtn.addEventListener('click', () => send(ctx, TIMELINE_ACTIONS.playToggle));

  return {
    el: root,
    update(state: EditorState, change: StoreChange | null): void {
      if (!timelineShouldUpdate(change)) return;
      render(state);
    },
    destroy(): void {
      cells.length = 0;
      root.remove();
    },
  };
};
