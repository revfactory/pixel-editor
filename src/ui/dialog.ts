// 모달 대화상자 틀(ui-dialogs).
// 브라우저 기본 대화상자(alert·confirm·prompt)는 응답을 기다리는 동안 브라우저 자동화를 멈추게 하므로
// 모든 대화상자를 DOM으로 그린다. 진행 상태(열림·확인·취소·키 처리)는 DOM 없이 검사할 수 있도록
// createDialogStack에 두고, DOM 코드는 클릭·키 이벤트를 그 객체로 넘기기만 한다.
import './dialog.css';
import type { NewDocumentOptions, NoticeLevel, PixelDocument } from '../core/types';
import type { PngExportOptions, SpriteSheetOptions } from '../io/types';
import { buildPngExportBody, buildSheetExportBody } from './export-dialog';
import { buildNewDocumentBody } from './new-document-dialog';
import { UI_CLASSES } from './types';
import type { DialogApi, DialogsApi, TargetLike } from './types';

// ─────────────────────────────────────────────────────────────
// 본문 모듈과 주고받는 형태
// ─────────────────────────────────────────────────────────────

/** 본문 모듈(new-document-dialog.ts, export-dialog.ts)이 요소를 만들 때 쓰는 도구 */
export interface DialogKit {
  readonly doc: Document;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
  /** type="button", UI_CLASSES.button */
  button(label: string): HTMLButtonElement;
  /** type="number", UI_CLASSES.input */
  numberInput(value: string, min: number, max: number | null): HTMLInputElement;
  /** type="text", UI_CLASSES.input */
  textInput(value: string, placeholder: string): HTMLInputElement;
  /** UI_CLASSES.input */
  select(options: readonly { readonly value: string; readonly label: string }[], value: string): HTMLSelectElement;
  /** 라벨 글자와 입력 요소를 한 줄로 묶는다. 라벨을 누르면 입력 요소에 초점이 간다 */
  field(label: string, control: HTMLElement, suffix?: string): HTMLLabelElement;
}

/** 대화상자 본문. 틀이 제목·버튼·키 처리를 맡고, 본문은 입력칸과 결과 계산만 맡는다 */
export interface DialogBody<T> {
  readonly el: HTMLElement;
  /** 지금 입력값으로 만든 결과. 입력이 잘못됐으면 null이고, 이때 확인 버튼이 비활성이 된다 */
  result(): T | null;
}

/** changed는 입력이 바뀔 때마다 본문이 부른다(틀이 확인 버튼 상태를 다시 계산한다) */
export type DialogBodyFactory<T> = (kit: DialogKit, changed: () => void) => DialogBody<T>;

// ─────────────────────────────────────────────────────────────
// DOM 없는 진행 상태
// ─────────────────────────────────────────────────────────────

/** 대화상자 키 처리에 쓰는 키 이벤트 값(Node 테스트에서 가짜 객체로 만들 수 있게) */
export interface DialogKeyEventLike {
  readonly key: string;
  /** IME 조합 중이면 true. 한글 이름을 입력하다 누른 Enter는 글자 확정이라 확인으로 보지 않는다 */
  readonly isComposing?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
}

export type DialogKeyCommand = 'accept' | 'dismiss';

/**
 * Enter를 그 요소의 기본 동작(누르기·펼치기·줄바꿈·링크 열기)에 맡기는 요소.
 * SELECT는 넣지 않는다(개정 3). 내보내기 대화상자는 첫 초점이 select라 여기서 Enter를 막으면 열자마자 누른 Enter가
 * 아무 일도 하지 않는다. 펼친 select 목록 안의 Enter는 브라우저가 목록 안에서 처리해 문서 keydown으로 오지 않으므로
 * 여기로 오는 SELECT의 Enter는 닫힌 select에서 누른 것이다
 */
const NATIVE_ENTER_TAGS: ReadonlySet<string> = new Set(['BUTTON', 'SUMMARY', 'TEXTAREA', 'A']);

/**
 * 키 하나를 대화상자 명령으로 바꾼다. Esc는 취소, Enter는 확인.
 * 초점이 버튼에 있으면 Enter는 그 버튼을 누르는 기본 동작에 맡긴다. 취소 버튼이나 프리셋 버튼에서
 * Enter를 눌렀는데 확인으로 처리되면 사용자가 고른 버튼과 다른 동작이 일어나기 때문이다.
 * 입력칸·닫힌 select·초점 없음에서 Enter는 확인이다.
 */
export function dialogKeyCommand(e: DialogKeyEventLike, target: TargetLike | null): DialogKeyCommand | null {
  if (e.isComposing === true) return null;
  if (e.key === 'Escape') return 'dismiss';
  if (e.key === 'Enter') {
    if (e.ctrlKey === true || e.metaKey === true || e.altKey === true) return null;
    const tag = target?.tagName?.toUpperCase() ?? '';
    return NATIVE_ENTER_TAGS.has(tag) ? null : 'accept';
  }
  return null;
}

/** 열린 대화상자 하나의 진행 상태 */
export interface DialogSession<T> {
  /** 확인하면 본문 결과, 취소하면 null로 끝난다 */
  readonly done: Promise<T | null>;
  isOpen(): boolean;
  /** 확인. 본문 결과가 null(입력 오류)이면 닫지 않고 false */
  accept(): boolean;
  /** 취소. done이 null로 끝난다 */
  dismiss(): void;
  /** Esc·Enter를 처리한다. 처리한 키면 true(호출자가 기본 동작과 전파를 막는다) */
  handleKey(e: DialogKeyEventLike, target: TargetLike | null): boolean;
}

export interface DialogStack {
  /** 하나라도 열려 있으면 true */
  isOpen(): boolean;
  /** 가장 나중에 연 대화상자. 키 입력은 이 대화상자만 받는다 */
  top(): DialogSession<unknown> | null;
  /**
   * 대화상자를 연다. result는 확인 시점의 결과(null이면 입력 오류),
   * close는 닫힐 때 한 번 불린다(DOM 요소 제거). close가 불리기 전에 isOpen이 갱신되고,
   * done은 close 뒤에 끝나므로 done을 기다린 쪽은 요소가 이미 사라진 상태를 본다.
   */
  open<T>(result: () => T | null, close: () => void): DialogSession<T>;
}

export function createDialogStack(): DialogStack {
  const sessions: DialogSession<unknown>[] = [];

  function open<T>(result: () => T | null, close: () => void): DialogSession<T> {
    let settled = false;
    let resolve: (value: T | null) => void = () => {};
    const done = new Promise<T | null>((r) => {
      resolve = r;
    });

    const finish = (value: T | null): void => {
      // 확인 버튼을 두 번 누르거나 Enter와 클릭이 겹쳐도 한 번만 끝낸다
      if (settled) return;
      settled = true;
      const i = sessions.indexOf(session);
      if (i >= 0) sessions.splice(i, 1);
      close();
      resolve(value);
    };

    const session: DialogSession<T> = {
      done,
      isOpen: () => !settled,
      accept: () => {
        if (settled) return false;
        const value = result();
        if (value === null) return false;
        finish(value);
        return true;
      },
      dismiss: () => finish(null),
      handleKey: (e, target) => {
        if (settled) return false;
        const command = dialogKeyCommand(e, target);
        if (command === 'dismiss') {
          finish(null);
          return true;
        }
        if (command === 'accept') {
          // 입력 오류로 닫히지 않아도 Enter는 처리한 것으로 본다(편집기 단축키로 넘어가지 않게)
          session.accept();
          return true;
        }
        return false;
      },
    };
    sessions.push(session);
    return session;
  }

  return {
    isOpen: () => sessions.length > 0,
    top: () => sessions[sessions.length - 1] ?? null,
    open,
  };
}

// ─────────────────────────────────────────────────────────────
// DOM 틀
// ─────────────────────────────────────────────────────────────

interface FrameSpec<T> {
  /** data-dialog 값. 자동화가 대화상자 종류를 찾을 때 쓴다 */
  readonly kind: string;
  readonly title: string;
  readonly okLabel: string;
  /** null이면 취소 버튼을 두지 않는다(알림). Esc는 그래도 닫는다 */
  readonly cancelLabel: string | null;
  readonly body: DialogBodyFactory<T>;
}

const MESSAGE_TITLES: Readonly<Record<NoticeLevel, string>> = {
  info: '알림',
  warn: '경고',
  error: '오류',
};

const FOCUSABLE = 'button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])';

function createKit(doc: Document): DialogKit {
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (className !== undefined && className !== '') node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  return {
    doc,
    el,
    button(label) {
      const b = el('button', UI_CLASSES.button, label);
      b.type = 'button';
      return b;
    },
    numberInput(value, min, max) {
      const input = el('input', UI_CLASSES.input);
      input.type = 'number';
      input.min = String(min);
      if (max !== null) input.max = String(max);
      input.step = '1';
      input.value = value;
      return input;
    },
    textInput(value, placeholder) {
      const input = el('input', UI_CLASSES.input);
      input.type = 'text';
      input.value = value;
      input.placeholder = placeholder;
      input.spellcheck = false;
      return input;
    },
    select(options, value) {
      const s = el('select', UI_CLASSES.input);
      for (const o of options) {
        const opt = el('option', undefined, o.label);
        opt.value = o.value;
        s.append(opt);
      }
      s.value = value;
      return s;
    },
    field(label, control, suffix) {
      const row = el('label', `${UI_CLASSES.row} pxe-dialog-field`);
      row.append(el('span', 'pxe-dialog-label', label), control);
      if (suffix !== undefined) row.append(el('span', 'pxe-dialog-suffix', suffix));
      return row;
    },
  };
}

/** Tab이 대화상자 밖 편집기 버튼으로 나가지 않게 처음과 끝을 잇는다 */
function trapTab(e: KeyboardEvent, box: HTMLElement): void {
  const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((node) => !node.matches(':disabled'));
  e.preventDefault();
  if (items.length === 0) return;
  const active = box.ownerDocument.activeElement;
  const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
  const step = e.shiftKey ? -1 : 1;
  const next = index < 0 ? (e.shiftKey ? items.length - 1 : 0) : (index + step + items.length) % items.length;
  items[next].focus();
}

function createDialogs(host: HTMLElement): DialogApi {
  const doc = host.ownerDocument;
  const kit = createKit(doc);
  const stack = createDialogStack();
  const boxes = new Map<DialogSession<unknown>, HTMLElement>();
  let seq = 0;
  let listening = false;

  // 문서 캡처 단계에서 받는다. 초점이 대화상자 밖(배경 막을 누른 뒤의 body 등)에 있어도 Esc·Enter가 동작하고,
  // 처리한 키는 window의 단축키 처리기까지 가지 않는다
  const onKeyDown = (e: KeyboardEvent): void => {
    const top = stack.top();
    if (top === null) return;
    if (e.key === 'Tab') {
      const box = boxes.get(top);
      if (box !== undefined) trapTab(e, box);
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    if (top.handleKey(e, target)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  function syncListener(): void {
    const want = stack.isOpen();
    if (want && !listening) doc.addEventListener('keydown', onKeyDown, true);
    if (!want && listening) doc.removeEventListener('keydown', onKeyDown, true);
    listening = want;
  }

  function openFrame<T>(spec: FrameSpec<T>): Promise<T | null> {
    const previousFocus = doc.activeElement;
    seq += 1;

    const layer = kit.el('div', 'pxe-dialog-layer');
    const shade = kit.el('div', 'pxe-dialog-backdrop');
    const box = kit.el('div', 'pxe-dialog');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.dataset.dialog = spec.kind;
    const title = kit.el('h2', 'pxe-dialog-title', spec.title);
    title.id = `pxe-dialog-title-${seq}`;
    box.setAttribute('aria-labelledby', title.id);

    const okButton = kit.button(spec.okLabel);
    okButton.dataset.dialogButton = 'ok';
    const actions = kit.el('div', `${UI_CLASSES.row} pxe-dialog-actions`);

    let body: DialogBody<T> | null = null;
    const refresh = (): void => {
      okButton.disabled = body === null || body.result() === null;
    };
    body = spec.body(kit, refresh);
    body.el.classList.add('pxe-dialog-body');
    const current = body;

    const session = stack.open<T>(
      () => current.result(),
      () => {
        boxes.delete(session);
        layer.remove();
        syncListener();
        // 대화상자를 연 버튼으로 초점을 돌려준다. 키보드 사용자가 위치를 잃지 않게 한다
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      },
    );
    boxes.set(session, box);

    if (spec.cancelLabel !== null) {
      const cancelButton = kit.button(spec.cancelLabel);
      cancelButton.dataset.dialogButton = 'cancel';
      cancelButton.addEventListener('click', () => session.dismiss());
      actions.append(cancelButton);
    }
    okButton.addEventListener('click', () => {
      session.accept();
    });
    actions.append(okButton);

    box.append(title, body.el, actions);
    layer.append(shade, box);
    // 배경 막을 눌러도 초점이 대화상자 밖으로 빠지지 않게 한다. 입력을 잃지 않도록 배경 막 클릭으로 닫지는 않는다
    shade.addEventListener('mousedown', (e) => e.preventDefault());
    // 대화상자 안에서 누른 키가 window의 편집기 키 처리(캔버스 입력 등)로 가지 않게 한다.
    // keyup은 막지 않는다. 대화상자를 열기 전에 누른 키(Space·Alt)의 뗌을 편집기가 받아야 하기 때문이다
    layer.addEventListener('keydown', (e) => e.stopPropagation());

    refresh();
    host.append(layer);
    syncListener();

    // 첫 입력칸에 초점. 입력칸이 없으면(확인·알림) 확인 버튼
    const firstInput = body.el.querySelector<HTMLElement>('input, select, textarea');
    if (firstInput !== null) {
      firstInput.focus();
      if (firstInput instanceof HTMLInputElement && firstInput.type !== 'checkbox' && firstInput.type !== 'radio') {
        firstInput.select();
      }
    } else {
      okButton.focus();
    }
    return session.done;
  }

  const openConfirm = (message: string, okLabel = '확인'): Promise<boolean> =>
    openFrame<true>({
      kind: 'confirm',
      title: '확인',
      okLabel,
      cancelLabel: '취소',
      body: (k) => {
        const el = k.el('div');
        el.append(k.el('p', 'pxe-dialog-message', message));
        return { el, result: () => true };
      },
    }).then((value) => value === true);

  const openMessage = (text: string, level: NoticeLevel = 'info'): Promise<void> =>
    openFrame<true>({
      kind: 'message',
      title: MESSAGE_TITLES[level],
      okLabel: '확인',
      cancelLabel: null,
      body: (k) => {
        const el = k.el('div');
        const p = k.el('p', 'pxe-dialog-message', text);
        p.dataset.level = level;
        if (level !== 'info') p.classList.add(UI_CLASSES.warning);
        el.append(p);
        return { el, result: () => true };
      },
    }).then(() => undefined);

  const openNewDocument = (initial: NewDocumentOptions): Promise<NewDocumentOptions | null> =>
    openFrame<NewDocumentOptions>({
      kind: 'new-document',
      title: '새 문서',
      okLabel: '만들기',
      cancelLabel: '취소',
      body: (k, changed) => buildNewDocumentBody(k, changed, initial),
    });

  const openExportPng = (pixelDoc: PixelDocument, initial: PngExportOptions): Promise<PngExportOptions | null> =>
    openFrame<PngExportOptions>({
      kind: 'export-png',
      title: 'PNG 내보내기',
      okLabel: '내보내기',
      cancelLabel: '취소',
      body: (k, changed) => buildPngExportBody(k, changed, pixelDoc, initial),
    });

  const openExportSheet = (pixelDoc: PixelDocument, initial: SpriteSheetOptions): Promise<SpriteSheetOptions | null> =>
    openFrame<SpriteSheetOptions>({
      kind: 'export-sheet',
      title: '스프라이트 시트 내보내기',
      okLabel: '내보내기',
      cancelLabel: '취소',
      body: (k, changed) => buildSheetExportBody(k, changed, pixelDoc, initial),
    });

  return {
    isOpen: () => stack.isOpen(),
    confirm: openConfirm,
    message: openMessage,
    newDocument: openNewDocument,
    exportPng: openExportPng,
    exportSheet: openExportSheet,
  };
}

export const dialogsApi: DialogsApi = { create: createDialogs };
