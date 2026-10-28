// 새 문서 대화상자 본문(ui-dialogs). 입력 검사와 결과 계산은 DOM 없는 순수 함수로 두고 테스트한다.
import { DEFAULT_DOC_NAME, DOC_SIZE_MAX, DOC_SIZE_MIN, DOC_SIZE_PRESETS } from '../core/types';
import type { NewDocumentOptions } from '../core/types';
import type { DialogBody, DialogKit } from './dialog';
import { UI_CLASSES } from './types';

// ─────────────────────────────────────────────────────────────
// 순수 함수
// ─────────────────────────────────────────────────────────────

function sizeError(label: '너비' | '높이', value: number): string | null {
  if (!Number.isFinite(value)) return `${label}에 숫자를 입력하세요.`;
  if (!Number.isInteger(value)) return `${label}는 정수여야 합니다.`;
  if (value < DOC_SIZE_MIN || value > DOC_SIZE_MAX) return `${label}는 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이여야 합니다.`;
  return null;
}

/**
 * 문서 크기 검사. 문제가 있으면 한국어 오류 문장, 없으면 null.
 * documentApi.create가 RangeError를 던지는 값(정수가 아니거나 DOC_SIZE_MIN~MAX 밖)을 미리 걸러 낸다
 */
export function validateDocSize(width: number, height: number): string | null {
  return sizeError('너비', width) ?? sizeError('높이', height);
}

/** 입력칸 글자를 숫자로. 빈칸은 0이 아니라 NaN으로 읽어 "숫자를 입력하세요" 오류가 나게 한다 */
export function parseSizeText(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

/** 대화상자 입력 상태. 입력칸 값을 글자 그대로 둔다(잘못된 값도 보여 주고 오류를 표시해야 하므로) */
export interface NewDocumentForm {
  readonly width: string;
  readonly height: string;
  readonly name: string;
}

export function initialNewDocumentForm(initial: NewDocumentOptions): NewDocumentForm {
  return { width: String(initial.width), height: String(initial.height), name: initial.name ?? '' };
}

/** 프리셋은 정사각형이다 */
export function applySizePreset(form: NewDocumentForm, size: number): NewDocumentForm {
  return { ...form, width: String(size), height: String(size) };
}

export function newDocumentFormError(form: NewDocumentForm): string | null {
  return validateDocSize(parseSizeText(form.width), parseSizeText(form.height));
}

/**
 * 확인했을 때 돌려줄 값. 입력이 잘못됐으면 null(확인 버튼 비활성).
 * 이름이 비면 name을 넣지 않아 documentApi.create가 기본 이름을 쓰게 한다. 팔레트는 initial 값을 그대로 넘긴다
 */
export function newDocumentResult(form: NewDocumentForm, initial: NewDocumentOptions): NewDocumentOptions | null {
  if (newDocumentFormError(form) !== null) return null;
  const name = form.name.trim();
  return {
    width: parseSizeText(form.width),
    height: parseSizeText(form.height),
    ...(name !== '' ? { name } : {}),
    ...(initial.palette !== undefined ? { palette: initial.palette } : {}),
  };
}

/** 지금 입력값이 프리셋과 같으면 그 크기, 아니면 null(프리셋 버튼 눌림 표시용) */
export function activePreset(form: NewDocumentForm): number | null {
  const w = parseSizeText(form.width);
  const h = parseSizeText(form.height);
  return w === h && DOC_SIZE_PRESETS.includes(w) ? w : null;
}

// ─────────────────────────────────────────────────────────────
// DOM 본문
// ─────────────────────────────────────────────────────────────

function markInvalid(input: HTMLInputElement, invalid: boolean): void {
  input.classList.toggle(UI_CLASSES.invalid, invalid);
  if (invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

export function buildNewDocumentBody(
  kit: DialogKit,
  changed: () => void,
  initial: NewDocumentOptions,
): DialogBody<NewDocumentOptions> {
  let form = initialNewDocumentForm(initial);
  const el = kit.el('div');

  const presetRow = kit.el('div', `${UI_CLASSES.row} pxe-dialog-presets`);
  presetRow.setAttribute('role', 'group');
  presetRow.setAttribute('aria-label', '크기 프리셋');
  presetRow.append(kit.el('span', 'pxe-dialog-label', '프리셋'));
  const presetButtons = DOC_SIZE_PRESETS.map((size) => {
    const b = kit.button(`${size}×${size}`);
    b.dataset.preset = String(size);
    b.addEventListener('click', () => {
      form = applySizePreset(form, size);
      widthInput.value = form.width;
      heightInput.value = form.height;
      sync();
    });
    presetRow.append(b);
    return { size, button: b };
  });

  const widthInput = kit.numberInput(form.width, DOC_SIZE_MIN, DOC_SIZE_MAX);
  widthInput.dataset.field = 'width';
  const heightInput = kit.numberInput(form.height, DOC_SIZE_MIN, DOC_SIZE_MAX);
  heightInput.dataset.field = 'height';
  const nameInput = kit.textInput(form.name, DEFAULT_DOC_NAME);
  nameInput.dataset.field = 'name';
  nameInput.maxLength = 64;

  const sizeRow = kit.el('div', `${UI_CLASSES.row} pxe-dialog-size-row`);
  sizeRow.append(kit.field('너비', widthInput, '화소'), kit.field('높이', heightInput, '화소'));

  const range = kit.el('p', 'pxe-dialog-note', `${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수`);
  const error = kit.el('p', 'pxe-dialog-error');
  error.setAttribute('role', 'alert');
  error.dataset.field = 'error';

  widthInput.addEventListener('input', () => {
    form = { ...form, width: widthInput.value };
    sync();
  });
  heightInput.addEventListener('input', () => {
    form = { ...form, height: heightInput.value };
    sync();
  });
  nameInput.addEventListener('input', () => {
    form = { ...form, name: nameInput.value };
    sync();
  });

  function sync(): void {
    const preset = activePreset(form);
    for (const p of presetButtons) {
      const on = p.size === preset;
      p.button.classList.toggle(UI_CLASSES.active, on);
      p.button.setAttribute('aria-pressed', String(on));
    }
    markInvalid(widthInput, sizeError('너비', parseSizeText(form.width)) !== null);
    markInvalid(heightInput, sizeError('높이', parseSizeText(form.height)) !== null);
    const message = newDocumentFormError(form);
    error.textContent = message ?? '';
    error.hidden = message === null;
    changed();
  }

  // 초점 순서가 너비 → 높이 → 이름이 되도록 크기 줄을 먼저 둔다(열릴 때 첫 입력칸인 너비에 초점이 간다)
  el.append(presetRow, sizeRow, range, kit.field('이름', nameInput), error);
  sync();

  return { el, result: () => newDocumentResult(form, initial) };
}
