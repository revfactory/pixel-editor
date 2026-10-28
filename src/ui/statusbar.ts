// 상태 표시줄: 도구, 커서 화소 좌표, 줌, 활성 레이어, 프레임, 선택 영역 크기, 최근 알림.
// 표시할 문자열은 순수 함수 statusSegments가 만들고, 패널은 그것을 그대로 보인다.
import { documentApi } from '../core/document';
import { TOOL_INFO } from '../core/types';
import type { EditorState, NoticeLevel, StoreChange } from '../core/types';
import { isRelevant, setText, zoomLabel } from './shell';
import type { Panel, PanelContext, PanelFactory } from './types';

/** [도구 라벨, 좌표, 줌, 레이어, 프레임, 선택 크기, 알림] */
export type StatusSegments = readonly [string, string, string, string, string, string, string];

/** 칸마다 툴팁·읽어 주기용 이름(statusSegments 순서) */
export const STATUS_SEGMENT_NAMES: StatusSegments = ['도구', '커서 좌표', '줌', '레이어', '프레임', '선택 영역', '알림'];

/** 상태 표시줄 칸 문자열(순수 함수). 값이 없는 칸은 '-', 알림이 없으면 빈 문자열 */
export function statusSegments(state: EditorState): StatusSegments {
  const { doc, hover, selection, notice } = state;
  const layer = documentApi.findLayer(doc, state.activeLayerId);
  return [
    TOOL_INFO[state.tool].label,
    hover === null ? '-' : `${hover.x}, ${hover.y}`,
    zoomLabel(state.view.zoom),
    layer === undefined ? '-' : layer.name,
    `${state.activeFrame + 1}/${doc.frames.length}`,
    selection === null ? '-' : `${selection.w}×${selection.h}`,
    notice === null ? '' : notice.text,
  ];
}

/** 커서가 문서 안 화소를 가리키면 true. 캔버스 위지만 문서 밖이면 좌표를 흐리게 보인다 */
export function hoverInside(state: EditorState): boolean {
  const h = state.hover;
  return h !== null && h.x >= 0 && h.y >= 0 && h.x < state.doc.width && h.y < state.doc.height;
}

const NOTICE_COLORS: Readonly<Record<NoticeLevel, string>> = {
  info: 'var(--pxe-text)',
  warn: 'var(--pxe-warn)',
  error: 'var(--pxe-danger)',
};

/** 알림 글자색(계약 테마 변수) */
export function noticeColor(level: NoticeLevel): string {
  return NOTICE_COLORS[level];
}

// 칸 순서와 같은 클래스. 좌표 칸은 글자 폭이 바뀌어도 흔들리지 않게 고정폭 글꼴을 쓴다(shell.css)
const SEGMENT_CLASSES: StatusSegments = [
  'pxe-status-tool',
  'pxe-status-coord',
  'pxe-status-zoom',
  'pxe-status-layer',
  'pxe-status-frame',
  'pxe-status-selection',
  'pxe-status-notice',
];

const STATUS_KEYS: readonly (keyof EditorState)[] = [
  'tool',
  'hover',
  'view',
  'activeLayerId',
  'activeFrame',
  'selection',
  'notice',
  'doc',
];

export const createStatusbar: PanelFactory = (_ctx: PanelContext): Panel => {
  const doc = document;
  const el = doc.createElement('div');
  el.className = 'pxe-status';

  const spans = SEGMENT_CLASSES.map((cls, i) => {
    const s = doc.createElement('span');
    s.className = `pxe-status-seg ${cls}`;
    s.title = STATUS_SEGMENT_NAMES[i];
    el.append(s);
    return s;
  });
  const coordEl = spans[1];
  const noticeEl = spans[6];
  // 알림만 읽어 준다. 좌표는 포인터를 움직일 때마다 바뀌어 읽어 주면 시끄럽다
  noticeEl.setAttribute('role', 'status');
  noticeEl.setAttribute('aria-live', 'polite');

  return {
    el,
    update(state: EditorState, change: StoreChange | null): void {
      if (!isRelevant(change, STATUS_KEYS)) return;
      const segs = statusSegments(state);
      segs.forEach((text, i) => setText(spans[i], text));
      coordEl.classList.toggle('pxe-status-outside', state.hover !== null && !hoverInside(state));
      if (state.notice === null) {
        noticeEl.style.removeProperty('color');
        noticeEl.title = STATUS_SEGMENT_NAMES[6];
      } else {
        noticeEl.style.setProperty('color', noticeColor(state.notice.level));
        // 긴 알림은 말줄임표로 잘리므로 전체 문장을 툴팁으로 보인다
        noticeEl.title = state.notice.text;
      }
    },
    destroy(): void {
      el.remove();
    },
  };
};
